import type { Context } from '@packages/types'
import type { AthleteInterface } from '@packages/types/athlete'

interface LinkAthleteAccountArgs {
	team: string
	holderId: string
	accountAthleteId: string
}

export const linkAthleteAccount = async (
	_parent: unknown,
	{ team, holderId, accountAthleteId }: LinkAthleteAccountArgs,
	{ athleteService, reportingService }: Context
): Promise<AthleteInterface> => {
	reportingService.startTrace({
		op: 'linkAthleteAccount',
		name: 'linkAthleteAccount'
	})
	try {
		return await athleteService.linkAthleteAccount({
			teamId: team,
			holderId,
			accountAthleteId
		})
	} catch (e) {
		reportingService.reportError({ error: e as Error })
		throw new Error((e as Error).message)
	} finally {
		reportingService.endTrace()
	}
}
