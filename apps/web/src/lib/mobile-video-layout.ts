/**
 * Android WebView can drop a video's layout box when a touch changes the
 * containing grid to a fixed fullscreen layer. Playback continues normally
 * behind the black surface. Rebuild only a missing box without detaching the
 * node, reloading its source or changing its playback position.
 */
export function recoverMobileVideoLayout(video: HTMLVideoElement): void {
  const host = video.parentElement;
  if (
    !host ||
    !video.isConnected ||
    !host.clientWidth ||
    !host.clientHeight ||
    video.getClientRects().length ||
    getComputedStyle(video).display === "none"
  ) {
    return;
  }
  const { display } = video.style;
  const priority = video.style.getPropertyPriority("display");
  video.style.setProperty("display", "none");
  // Commit the hidden layout before restoring the original rule.
  void video.offsetWidth;
  video.style.setProperty("display", display, priority);
}
