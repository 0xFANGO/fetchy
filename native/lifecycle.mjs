export function shouldStopIdle(controller, bridge, now = Date.now(), idleMs = 5 * 60_000) {
	const busy =
		['running', 'cancelling'].includes(controller.task?.status) ||
		controller.choosingDirectory ||
		controller.webSaves > 0 ||
		controller.library?.active?.size > 0 ||
		controller.library?.preparing > 0 ||
		Boolean(controller.library?.urlDownloads?.size) ||
		controller.resolvers.size > 0;
	return !busy && bridge.clientCount === 0 && now - bridge.lastActivity > idleMs;
}
