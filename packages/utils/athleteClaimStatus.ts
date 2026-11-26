import { AthleteClaimStatus } from '@packages/enums/trackRecord'

export const resolveAthleteClaimStatus = ({
	userId,
	email
}: {
	userId: string | null
	email: string | null
}): AthleteClaimStatus => {
	if (userId !== null && userId.length > 0) {
		return AthleteClaimStatus.Joined
	}

	if (email !== null && email.trim().length > 0) {
		return AthleteClaimStatus.Invited
	}

	return AthleteClaimStatus.Unclaimed
}
