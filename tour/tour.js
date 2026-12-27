// The headings and complete instructions also work without a player.
const video = document.querySelector('video')
const section = document.querySelector('section')
const entries = [...section.querySelectorAll('h3')]
const unavailable = document.querySelector('#unavailable')
const missingTrack = document.querySelector('#missing-track')

function showPoster() {
  if (video.hidden) return
  const moveFocus = document.activeElement === video || section.contains(document.activeElement)
  video.hidden = true
  document.querySelector('figure img').hidden = false
  missingTrack.hidden = true
  unavailable.hidden = false
  if (moveFocus) unavailable.focus()
  for (const button of section.querySelectorAll('button')) {
    button.replaceWith(...button.childNodes)
  }
}

function highlightChapter() {
  const current = entries.findLast(entry => Number(entry.dataset.start) <= video.currentTime)
  for (const button of section.querySelectorAll('button')) {
    if (button.parentElement === current) button.setAttribute('aria-current', 'step')
    else button.removeAttribute('aria-current')
  }
}

function playFrom(start, button) {
  video.currentTime = start
  video.play().catch(() => {
    // A pause or a new seek may interrupt play. Keep the native controls available.
    if (video.error) showPoster()
  })
  const bounds = video.getBoundingClientRect()
  if (bounds.top < 0 || bounds.bottom > innerHeight) {
    video.scrollIntoView({ block: 'nearest' })
    const target = button.getBoundingClientRect()
    if (target.top < 0 || target.bottom > innerHeight) video.focus({ preventScroll: true })
  }
}

if (video.error || !video.canPlayType?.('video/mp4; codecs="avc1.640028"')) {
  showPoster()
} else {
  video.addEventListener('error', showPoster)
  for (const track of video.querySelectorAll('track')) {
    track.addEventListener('error', () => { missingTrack.hidden = video.hidden })
    if (track.readyState === HTMLTrackElement.ERROR) missingTrack.hidden = false
  }

  // Some browsers leave every track disabled despite the default attribute.
  // Set the initial choice once, then leave the native CC menu in control.
  video.addEventListener('loadedmetadata', () => {
    if (![...video.textTracks].some(track => track.mode === 'showing')) {
      video.querySelector('track[default]').track.mode = 'showing'
    }
  }, { once: true })

  for (const entry of entries) {
    const button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('aria-controls', video.id)
    button.setAttribute('aria-label', section.dataset.play + ' ' + entry.textContent.trim())
    button.append(...entry.childNodes)
    entry.append(button)
    button.addEventListener('click', () => playFrom(Number(entry.dataset.start), button))
  }

  video.addEventListener('seeking', highlightChapter)
  video.addEventListener('timeupdate', highlightChapter)
  video.addEventListener('play', highlightChapter)
}
