import { injectable, inject, singleton } from 'tsyringe'

import { AthleteClaimStatus, BulkAthleteImportIssueReason } from '@packages/enums/trackRecord'
import type { AthleteFilter } from '@packages/repositories/athlete/AthleteRepository'
import { AthleteRepository } from '@packages/repositories/athlete/AthleteRepository'
import { TeamRepository } from '@packages/repositories/team/TeamRepository'
import { VideoRepository } from '@packages/repositories/video/VideoRepository'
import { VideoPerformanceRepository } from '@packages/repositories/videoPerformance/VideoPerformanceRepository'
import { AthleteInviteService } from '@packages/services/athleteInvite/AthleteInviteService'
import { EntitlementService } from '@packages/services/billing/EntitlementService'
import { VideoService } from '@packages/services/video/VideoService'
import ReportErrors, {
	NoTrace
} from '@packages/services/logging/decorators/reportErrors'
import { ReportingService } from '@packages/services/logging/ReportingService'
import { resolveAthleteClaimStatus } from '@packages/utils/athleteClaimStatus'
import { pickRandomAthleteColor } from '@packages/utils/athleteColor'
import type {
	AthleteInterface,
	BulkAthleteImportRowResult,
	BulkAthleteRowInput,
	BulkCreateAthletesResult,
	CreateAthleteResult
} from '@packages/types/athlete'

const MAX_BULK_ATHLETES = 50

@injectable()
@singleton()
@ReportErrors()
export class AthleteService {
	constructor(
		@inject(AthleteRepository) private athleteRepository: AthleteRepository,
		@inject(TeamRepository) private teamRepository: TeamRepository,
		@inject(VideoRepository) private videoRepository: VideoRepository,
		@inject(VideoPerformanceRepository)
		private videoPerformanceRepository: VideoPerformanceRepository,
		@inject(AthleteInviteService)
		private athleteInviteService: AthleteInviteService,
		@inject(EntitlementService)
		private entitlementService: EntitlementService,
		@inject(VideoService) private videoService: VideoService,
		@inject(ReportingService) private reportingService: ReportingService
	) {}

	public async createAthlete({
		data,
		sendInvite = false
	}: {
		data: Pick<AthleteInterface, 'teamId' | 'companyId' | 'firstName' | 'lastName' | 'color'> &
			Partial<Pick<AthleteInterface, 'email' | 'userId'>>
		sendInvite?: boolean
	}): Promise<CreateAthleteResult> {
		const email = this.requireOptionalEmail({ email: data.email })
		await this.entitlementService.assertCanAddAthletes({
			companyId: data.companyId,
			additionalCount: 1
		})
		const athlete = await this.athleteRepository.create({
			data: {
				...data,
				email
			}
		})

		if (!sendInvite || athlete.email === null) {
			return { athlete, invite: null, inviteEmailSent: null }
		}

		const { invite, emailSent } = await this.athleteInviteService.createAthleteInvite({
			teamId: data.teamId,
			email: athlete.email
		})

		return { athlete, invite, inviteEmailSent: emailSent }
	}

	public async bulkCreateAthletes({
		teamId,
		companyId,
		athletes,
		sendInvites = false
	}: {
		teamId: string
		companyId: string
		athletes: BulkAthleteRowInput[]
		sendInvites?: boolean
	}): Promise<BulkCreateAthletesResult> {
		if (athletes.length === 0) {
			return { created: [], skipped: [], failed: [], inviteEmailsFailed: [] }
		}

		if (athletes.length > MAX_BULK_ATHLETES) {
			throw new Error(`Cannot import more than ${MAX_BULK_ATHLETES} athletes at once`)
		}

		const team = await this.teamRepository.findOne({ filter: { id: teamId } })
		if (!team) {
			throw new Error('Team not found')
		}

		if (team.companyId !== companyId) {
			throw new Error('Team does not belong to the specified company')
		}

		const skipped: BulkAthleteImportRowResult[] = []
		const failed: BulkAthleteImportRowResult[] = []
		const inviteEmailsFailed: BulkAthleteImportRowResult[] = []
		const emailsInBatch = new Set<string>()
		const rowsToCreate: Array<{
			row: number
			data: Pick<
				AthleteInterface,
				'teamId' | 'companyId' | 'firstName' | 'lastName' | 'color'
			> & { email: string | null }
		}> = []

		const normalizedRows = athletes.map((athlete, index) => ({
			row: index,
			firstName: athlete.firstName.trim(),
			lastName: athlete.lastName.trim(),
			email: athlete.email?.trim().toLowerCase() ?? ''
		}))

		const candidateEmails = normalizedRows
			.filter(row => this.isValidAthleteEmail({ email: row.email }))
			.map(row => row.email)

		const existingAthletes = await this.athleteRepository.findByEmailsInTeam({
			teamId,
			emails: candidateEmails
		})
		const existingEmails = new Set(
			existingAthletes.flatMap(athlete =>
				athlete.email === null ? [] : [athlete.email.toLowerCase()]
			)
		)

		for (const row of normalizedRows) {
			if (!row.firstName || !row.lastName) {
				failed.push({
					row: row.row,
					email: row.email,
					reason: BulkAthleteImportIssueReason.MissingName
				})
				continue
			}

			const email = this.normalizeOptionalEmail({ email: row.email })
			if (row.email.length > 0 && email === null) {
				failed.push({
					row: row.row,
					email: row.email,
					reason: BulkAthleteImportIssueReason.InvalidEmail
				})
				continue
			}

			if (email !== null && emailsInBatch.has(email)) {
				skipped.push({
					row: row.row,
					email: row.email,
					reason: BulkAthleteImportIssueReason.DuplicateInBatch
				})
				continue
			}

			if (email !== null && existingEmails.has(email)) {
				skipped.push({
					row: row.row,
					email,
					reason: BulkAthleteImportIssueReason.AlreadyOnTeam
				})
				continue
			}

			if (email !== null) {
				emailsInBatch.add(email)
			}
			rowsToCreate.push({
				row: row.row,
				data: {
					teamId,
					companyId,
					firstName: row.firstName,
					lastName: row.lastName,
					email,
					color: pickRandomAthleteColor()
				}
			})
		}

		// Gate on creatable rows only so skipped/invalid entries don't consume seats.
		if (rowsToCreate.length > 0) {
			await this.entitlementService.assertCanAddAthletes({
				companyId,
				additionalCount: rowsToCreate.length
			})
		}

		const created = await this.athleteRepository.createMany({
			data: rowsToCreate.map(entry => entry.data)
		})

		if (sendInvites) {
			await Promise.all(
				created.map(async (athlete, index) => {
					if (athlete.email === null) {
						return
					}

					const rowEntry = rowsToCreate[index]
					const { emailSent } =
						await this.athleteInviteService.createAthleteInvite({
							teamId,
							email: athlete.email
						})

					if (!emailSent) {
						inviteEmailsFailed.push({
							row: rowEntry?.row ?? index,
							email: athlete.email,
							reason: BulkAthleteImportIssueReason.InviteEmailFailed
						})
					}
				})
			)
		}

		return { created, skipped, failed, inviteEmailsFailed }
	}

	public async findAthlete({ filter }: { filter: AthleteFilter }): Promise<AthleteInterface | null> {
		return this.athleteRepository.findOne({ filter })
	}

	public async findAthleteOrFail({ filter }: { filter: AthleteFilter }): Promise<AthleteInterface> {
		const athlete = await this.athleteRepository.findOne({ filter })
		if (!athlete) {
			const error = new Error(`No athlete found with filter: ${JSON.stringify(filter)}`)
			this.reportingService.reportError({ error })
			throw error
		}
		return athlete
	}

	public async findAthletes({ filter }: { filter: AthleteFilter }): Promise<AthleteInterface[]> {
		return this.athleteRepository.find({ filter })
	}

	public async updateAthlete({ filter, data }: {
		filter: AthleteFilter
		data: Partial<Pick<AthleteInterface, 'firstName' | 'lastName' | 'email' | 'color'>>
	}): Promise<AthleteInterface | null> {
		const nextData = {
			...data,
			...(data.email !== undefined && {
				email: this.requireOptionalEmail({ email: data.email })
			})
		}
		return this.athleteRepository.update({ filter, data: nextData })
	}

	public async linkAthleteAccount({
		teamId,
		holderId,
		accountAthleteId
	}: {
		teamId: string
		holderId: string
		accountAthleteId: string
	}): Promise<AthleteInterface> {
		if (holderId === accountAthleteId) {
			throw new Error('Choose a different athlete account to link')
		}

		const holder = await this.athleteRepository.findOne({
			filter: { id: holderId, teamId }
		})
		if (!holder) {
			throw new Error('Roster name not found on this team')
		}

		const account = await this.athleteRepository.findOne({
			filter: { id: accountAthleteId, teamId }
		})
		if (!account) {
			throw new Error('Athlete account not found on this team')
		}

		if (
			resolveAthleteClaimStatus({
				userId: holder.userId,
				email: holder.email
			}) !== AthleteClaimStatus.Unclaimed
		) {
			throw new Error('This roster name is already linked or has an invite email')
		}

		if (account.userId === null) {
			throw new Error('That athlete has not joined yet')
		}

		const claimed = await this.athleteRepository.claimAccount({
			teamId,
			holderId,
			account: {
				id: account.id,
				userId: account.userId,
				email: account.email,
				firstName: account.firstName,
				lastName: account.lastName,
				dateOfBirth: account.dateOfBirth,
				parentalConsentStatus: account.parentalConsentStatus,
				parentEmail: account.parentEmail,
				parentalConsentToken: account.parentalConsentToken,
				parentalConsentAt: account.parentalConsentAt
			}
		})

		await this.videoService.reconcilePRFlagsForAthlete({
			teamId,
			athleteId: holderId
		})

		return claimed
	}

	public async deleteAthlete({
		id,
		teamId,
		deleteVideos
	}: {
		id: string
		teamId: string
		deleteVideos: boolean
	}): Promise<boolean> {
		const existing = await this.athleteRepository.findOne({
			filter: { id, teamId }
		})

		if (!existing) {
			const error = new Error(`Athlete with id ${id} not found`)
			this.reportingService.reportError({ error })
			throw error
		}

		if (deleteVideos) {
			await this.videoPerformanceRepository.deleteByAthleteId({
				athleteId: id,
				teamId
			})
			await this.videoRepository.deleteByAthleteId({ athleteId: id, teamId })
		}

		const deleted = await this.athleteRepository.softDelete({ id, teamId })

		if (deleted !== null && existing.userId) {
			await this.teamRepository.removeTeamUser({
				teamId,
				userId: existing.userId
			})
		}

		return deleted !== null
	}

	public async linkUserToAthlete({ id, userId }: { id: string; userId: string }): Promise<AthleteInterface | null> {
		return this.athleteRepository.linkUser({ id, userId })
	}

	@NoTrace()
	private isValidAthleteEmail({ email }: { email: string }): boolean {
		return email.length > 0 && email.includes('@') && email.includes('.')
	}

	@NoTrace()
	private normalizeOptionalEmail({
		email
	}: {
		email: string | null | undefined
	}): string | null {
		if (email === null || email === undefined) {
			return null
		}

		const trimmed = email.trim().toLowerCase()
		if (!this.isValidAthleteEmail({ email: trimmed })) {
			return null
		}

		return trimmed
	}

	@NoTrace()
	private requireOptionalEmail({
		email
	}: {
		email: string | null | undefined
	}): string | null {
		if (email === null || email === undefined || email.trim().length === 0) {
			return null
		}

		const normalized = this.normalizeOptionalEmail({ email })
		if (normalized === null) {
			throw new Error('A valid email is required')
		}

		return normalized
	}
}
