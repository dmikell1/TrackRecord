import { and, eq, inArray, isNull, type SQL } from 'drizzle-orm'
import { inject, injectable, singleton } from 'tsyringe'

import { getDb } from '@packages/database/createPostgresConnection'
import { athletes, videoPerformances, videos } from '@packages/database/schema'
import { ParentalConsentStatus } from '@packages/enums/trackRecord'
import { BaseRepository } from '@packages/repositories/BaseRepository'
import ReportErrors from '@packages/services/logging/decorators/reportErrors'
import { ReportingService } from '@packages/services/logging/ReportingService'
import type { AthleteInterface } from '@packages/types/athlete'
import { performanceIdsToDropOnClaim } from '@packages/utils/performanceIdsToDropOnClaim'

export type AthleteFilter = {
	id?: string
	teamId?: string
	companyId?: string
	userId?: string
	email?: string
	parentalConsentToken?: string
	includeDeleted?: boolean
}

type AthleteRow = typeof athletes.$inferSelect

@injectable()
@singleton()
@ReportErrors()
export class AthleteRepository extends BaseRepository<
	typeof athletes,
	AthleteInterface,
	AthleteFilter
> {
	constructor(@inject(ReportingService) reportingService: ReportingService) {
		super(reportingService, athletes)
	}

	protected mapRow(row: AthleteRow): AthleteInterface {
		return {
			id: row.id,
			teamId: row.teamId,
			companyId: row.companyId,
			userId: row.userId,
			firstName: row.firstName,
			lastName: row.lastName,
			email: row.email,
			color: row.color,
			dateOfBirth: row.dateOfBirth,
			parentalConsentStatus:
				(row.parentalConsentStatus as ParentalConsentStatus) ??
				ParentalConsentStatus.NotRequired,
			parentEmail: row.parentEmail,
			parentalConsentToken: row.parentalConsentToken,
			parentalConsentAt: row.parentalConsentAt,
			deletedAt: row.deletedAt,
			createdAt: row.createdAt,
			updatedAt: row.updatedAt
		}
	}

	protected buildConditions({ filter }: { filter: AthleteFilter }): SQL[] {
		const parts: SQL[] = []
		if (filter.id !== undefined) parts.push(eq(athletes.id, filter.id))
		if (filter.teamId !== undefined) parts.push(eq(athletes.teamId, filter.teamId))
		if (filter.companyId !== undefined) parts.push(eq(athletes.companyId, filter.companyId))
		if (filter.userId !== undefined) parts.push(eq(athletes.userId, filter.userId))
		if (filter.email !== undefined) parts.push(eq(athletes.email, filter.email.toLowerCase()))
		if (filter.parentalConsentToken !== undefined) {
			parts.push(eq(athletes.parentalConsentToken, filter.parentalConsentToken))
		}
		if (filter.includeDeleted !== true) parts.push(isNull(athletes.deletedAt))
		return parts
	}

	public async create({ data }: {
		data: Pick<AthleteInterface, 'teamId' | 'companyId' | 'firstName' | 'lastName' | 'color'> &
			Partial<
				Pick<
					AthleteInterface,
					| 'email'
					| 'userId'
					| 'dateOfBirth'
					| 'parentalConsentStatus'
					| 'parentEmail'
					| 'parentalConsentToken'
					| 'parentalConsentAt'
				>
			>
	}): Promise<AthleteInterface> {
		return super.insertReturning({
			values: {
				teamId: data.teamId,
				companyId: data.companyId,
				firstName: data.firstName,
				lastName: data.lastName,
				email: this.normalizeEmail({ email: data.email }),
				color: data.color,
				...(data.userId !== undefined && { userId: data.userId }),
				...(data.dateOfBirth !== undefined && { dateOfBirth: data.dateOfBirth }),
				...(data.parentalConsentStatus !== undefined && {
					parentalConsentStatus: data.parentalConsentStatus
				}),
				...(data.parentEmail !== undefined && { parentEmail: data.parentEmail }),
				...(data.parentalConsentToken !== undefined && {
					parentalConsentToken: data.parentalConsentToken
				}),
				...(data.parentalConsentAt !== undefined && {
					parentalConsentAt: data.parentalConsentAt
				})
			}
		})
	}

	public async findByEmailsInTeam({
		teamId,
		emails
	}: {
		teamId: string
		emails: string[]
	}): Promise<AthleteInterface[]> {
		if (emails.length === 0) {
			return []
		}

		try {
			const normalizedEmails = [
				...new Set(emails.map(email => email.toLowerCase()))
			]
			const db = getDb()
			const rows = await db
				.select()
				.from(athletes)
				.where(
					and(
						eq(athletes.teamId, teamId),
						isNull(athletes.deletedAt),
						inArray(athletes.email, normalizedEmails)
					)
				)

			return rows.map(row => this.mapRow(row))
		} catch (error) {
			this.reportingService.reportError({ error: error as Error })
			throw error
		}
	}

	public async createMany({
		data
	}: {
		data: Array<
			Pick<
				AthleteInterface,
				'teamId' | 'companyId' | 'firstName' | 'lastName' | 'color'
			> &
				Partial<Pick<AthleteInterface, 'email' | 'userId'>>
		>
	}): Promise<AthleteInterface[]> {
		if (data.length === 0) {
			return []
		}

		try {
			const db = getDb()
			const values = data.map(athlete => ({
				teamId: athlete.teamId,
				companyId: athlete.companyId,
				firstName: athlete.firstName,
				lastName: athlete.lastName,
				email: this.normalizeEmail({ email: athlete.email }),
				color: athlete.color,
				...(athlete.userId !== undefined && { userId: athlete.userId })
			}))
			const rows = await db.insert(athletes).values(values).returning()

			return rows.map(row => this.mapRow(row))
		} catch (error) {
			this.reportingService.reportError({ error: error as Error })
			throw error
		}
	}

	public async softDelete({ id, teamId }: { id: string; teamId: string }): Promise<AthleteInterface | null> {
		try {
			const db = getDb()
			const [row] = await db
				.update(athletes)
				.set({ deletedAt: new Date() })
				.where(and(eq(athletes.id, id), eq(athletes.teamId, teamId)))
				.returning()
			return row ? this.mapRow(row) : null
		} catch (error) {
			this.reportingService.reportError({ error: error as Error })
			throw error
		}
	}

	public async linkUser({ id, userId }: { id: string; userId: string }): Promise<AthleteInterface | null> {
		return super.update({ filter: { id }, data: { userId } })
	}

	public async claimAccount({
		teamId,
		holderId,
		account
	}: {
		teamId: string
		holderId: string
		account: Pick<
			AthleteInterface,
			| 'id'
			| 'email'
			| 'firstName'
			| 'lastName'
			| 'dateOfBirth'
			| 'parentalConsentStatus'
			| 'parentEmail'
			| 'parentalConsentToken'
			| 'parentalConsentAt'
		> & { userId: string }
	}): Promise<AthleteInterface> {
		try {
			const db = getDb()
			return await db.transaction(async tx => {
				const holderPerformances = await tx
					.select({ videoId: videoPerformances.videoId })
					.from(videoPerformances)
					.where(
						and(
							eq(videoPerformances.teamId, teamId),
							eq(videoPerformances.athleteId, holderId)
						)
					)
				const accountPerformances = await tx
					.select({
						id: videoPerformances.id,
						videoId: videoPerformances.videoId
					})
					.from(videoPerformances)
					.where(
						and(
							eq(videoPerformances.teamId, teamId),
							eq(videoPerformances.athleteId, account.id)
						)
					)
				const dropIds = performanceIdsToDropOnClaim({
					holderVideoIds: holderPerformances.map(row => row.videoId),
					accountPerformances
				})

				if (dropIds.length > 0) {
					await tx
						.delete(videoPerformances)
						.where(inArray(videoPerformances.id, dropIds))
				}

				await tx
					.update(videoPerformances)
					.set({ athleteId: holderId, updatedAt: new Date() })
					.where(
						and(
							eq(videoPerformances.teamId, teamId),
							eq(videoPerformances.athleteId, account.id)
						)
					)
				await tx
					.update(videos)
					.set({ athleteId: holderId, updatedAt: new Date() })
					.where(
						and(eq(videos.teamId, teamId), eq(videos.athleteId, account.id))
					)
				await tx
					.update(athletes)
					.set({ deletedAt: new Date(), updatedAt: new Date() })
					.where(and(eq(athletes.id, account.id), eq(athletes.teamId, teamId)))

				const [holder] = await tx
					.update(athletes)
					.set({
						userId: account.userId,
						email: this.normalizeEmail({ email: account.email }),
						firstName: account.firstName,
						lastName: account.lastName,
						dateOfBirth: account.dateOfBirth,
						parentalConsentStatus: account.parentalConsentStatus,
						parentEmail: account.parentEmail,
						parentalConsentToken: account.parentalConsentToken,
						parentalConsentAt: account.parentalConsentAt,
						updatedAt: new Date()
					})
					.where(and(eq(athletes.id, holderId), eq(athletes.teamId, teamId)))
					.returning()

				if (!holder) {
					throw new Error('Failed to link athlete account')
				}

				return this.mapRow(holder)
			})
		} catch (error) {
			this.reportingService.reportError({ error: error as Error })
			throw error
		}
	}

	private normalizeEmail({
		email
	}: {
		email: string | null | undefined
	}): string | null {
		if (email === null || email === undefined) {
			return null
		}

		const trimmed = email.trim().toLowerCase()
		return trimmed.length > 0 ? trimmed : null
	}
}
