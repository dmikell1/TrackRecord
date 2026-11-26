import { AthleteClaimStatus } from '@packages/enums/trackRecord'
import type { Context } from '@packages/types'
import type { AthleteInterface } from '@packages/types/athlete'
import { resolveAthleteClaimStatus } from '@packages/utils/athleteClaimStatus'

export const Athlete = {
	claimStatus: (parent: AthleteInterface): AthleteClaimStatus => {
		return resolveAthleteClaimStatus({
			userId: parent.userId,
			email: parent.email
		})
	},
	avatarUrl: async (
		parent: AthleteInterface,
		_args: unknown,
		{ userService }: Context
	): Promise<string | null> => {
		if (!parent.userId) {
			return null
		}

		const user = await userService.findUser({ filter: { id: parent.userId } })
		if (!user) {
			return null
		}

		const avatar = user.avatar?.trim()
		return avatar && avatar.length > 0 ? avatar : null
	}
}
