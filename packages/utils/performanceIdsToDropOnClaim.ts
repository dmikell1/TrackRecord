export const performanceIdsToDropOnClaim = ({
	holderVideoIds,
	accountPerformances
}: {
	holderVideoIds: string[]
	accountPerformances: Array<{ id: string; videoId: string }>
}): string[] => {
	const holderVideos = new Set(holderVideoIds)

	return accountPerformances
		.filter(performance => holderVideos.has(performance.videoId))
		.map(performance => performance.id)
}
