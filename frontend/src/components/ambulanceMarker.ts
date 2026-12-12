/** The ambulance map marker, shared by the driver app's map and the demo map. */
export function ambulanceElement() {
  const el = document.createElement('div')
  el.className = 'amb-marker'
  el.innerHTML = `
    <div class="amb-halo"></div>
    <svg viewBox="0 0 40 64" width="30" height="48" aria-label="Ambulance">
      <defs>
        <linearGradient id="amb-body" x1="0" x2="1">
          <stop offset="0" stop-color="#E9E4DC"/><stop offset=".5" stop-color="#FFFFFF"/><stop offset="1" stop-color="#D9D3CA"/>
        </linearGradient>
      </defs>
      <rect x="4" y="3" width="32" height="58" rx="7" fill="#101010" opacity=".25" transform="translate(1.5 2)"/>
      <rect x="4" y="3" width="32" height="58" rx="7" fill="url(#amb-body)" stroke="#641B32" stroke-width="1.5"/>
      <rect x="8" y="6" width="24" height="10" rx="3" fill="#3D4A5C"/>
      <rect x="9" y="19" width="22" height="4" rx="2" fill="#F52235"/>
      <rect x="9" y="19" width="11" height="4" rx="2" fill="#2F6BFF" class="amb-light"/>
      <path d="M17 32h6v6h6v6h-6v6h-6v-6h-6v-6h6z" fill="#F52235"/>
      <rect x="8" y="54" width="24" height="4" rx="2" fill="#802641"/>
    </svg>`
  return el
}
