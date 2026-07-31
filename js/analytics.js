/** Local no-op analytics — nothing is sent off-machine. */
function track() {}
function trackOnce() {}
function installErrorTracking() {}

export { installErrorTracking, track, trackOnce };
