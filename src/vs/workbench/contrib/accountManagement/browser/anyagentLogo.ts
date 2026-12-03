/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-114: the AnyAgent app logo (the dark squircle with the four-stroke "M" mark of the app icon,
 * resources/darwin/code.icns), as inline SVG markup so it stays crisp at any size. Source:
 * resources/AnyAgent-logo-squircle.svg (ids made unique so the markup can sit in any document).
 */
export function anyAgentLogoSvg(size: number): string {
	return `<svg width="${size}" height="${size}" viewBox="0 0 160 160" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
<g filter="url(#anyagent-logo-inner-shadow)">
<rect width="160" height="160" rx="36" fill="url(#anyagent-logo-tile)"/>
<rect x="0.5" y="0.5" width="159" height="159" rx="35.5" stroke="#33405C" stroke-opacity="0.55"/>
<path d="M24 108L51 55" stroke="#0DADFA" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M51 55L78 108" stroke="#0070D6" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M82 108L109 55" stroke="#3366F5" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M109 55L136 108" stroke="#2E40A8" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/>
</g>
<defs>
<filter id="anyagent-logo-inner-shadow" x="0" y="0" width="160" height="161" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
<feFlood flood-opacity="0" result="BackgroundImageFix"/>
<feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/>
<feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha"/>
<feOffset dy="1"/>
<feGaussianBlur stdDeviation="5"/>
<feComposite in2="hardAlpha" operator="arithmetic" k2="-1" k3="1"/>
<feColorMatrix type="matrix" values="0 0 0 0 0.45 0 0 0 0 0.58 0 0 0 0 0.8 0 0 0 0.1 0"/>
<feBlend mode="screen" in2="shape" result="innerShadow"/>
</filter>
<linearGradient id="anyagent-logo-tile" x1="-16.3451" y1="74.4608" x2="169.807" y2="115.323" gradientUnits="userSpaceOnUse">
<stop stop-color="#242E4A"/>
<stop offset="1" stop-color="#11172B"/>
</linearGradient>
</defs>
</svg>`;
}
