import React from 'react';

/** Small flat drawings of a browser window for the three setup steps. Colours come from the theme tokens (see `.drawing` in style.css). */
const W = 148, H = 92;

function Frame({ children }: { children?: React.ReactNode }) {
  return <>
    <rect className="d-frame" x="1" y="1" width={W - 2} height={H - 2} rx="8" />
    <path className="d-bar" d={`M1 9a8 8 0 0 1 8-8h${W - 18}a8 8 0 0 1 8 8v10H1z`} />
    <circle className="d-dot" cx="10" cy="10" r="2.2" /><circle className="d-dot" cx="17" cy="10" r="2.2" /><circle className="d-dot" cx="24" cy="10" r="2.2" />
    <line className="d-rule" x1="1" y1="19" x2={W - 1} y2="19" />
    {children}
  </>;
}

/** Step 1: the address bar, highlighted, with the extensions address typed in. */
export function AddressDrawing() {
  return <svg className="drawing" viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true">
    <Frame>
      <rect className="d-accent-soft" x="31" y="4.5" width="106" height="11" rx="5.5" />
      <rect className="d-accent-text" x="37" y="8.5" width="54" height="3" rx="1.5" />
      <rect className="d-accent" x="93" y="7" width="1.6" height="6" rx=".8" />
      <rect className="d-line" x="12" y="30" width="62" height="5" rx="2.5" />
      <rect className="d-soft" x="12" y="42" width="124" height="16" rx="4" />
      <rect className="d-soft" x="12" y="63" width="124" height="16" rx="4" />
    </Frame>
  </svg>;
}

/** Step 2: the Developer mode switch, top right (Chrome, Brave, others), top left (the same page in an Arabic browser, which mirrors it) or at the bottom of the left column (Edge). */
export function SwitchDrawing({ place }: { place: 'top-right' | 'top-left' | 'bottom-left' }) {
  const toggle = (x: number, y: number) => <g>
    <circle className="d-halo" cx={x + 7} cy={y + 4.5} r="11" />
    <rect className="d-accent" x={x} y={y} width="14" height="9" rx="4.5" />
    <circle className="d-knob" cx={x + 9.5} cy={y + 4.5} r="3" />
  </g>;
  return <svg className="drawing" viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true">
    <Frame>
      <rect className="d-soft" x="31" y="4.5" width="106" height="11" rx="5.5" />
      {place === 'bottom-left' ? <>
        <path className="d-side" d={`M1 19h42v${H - 21}H9a8 8 0 0 1-8-8z`} />
        <rect className="d-line" x="8" y="27" width="28" height="4" rx="2" />
        <rect className="d-line" x="8" y="36" width="22" height="4" rx="2" />
        <rect className="d-line" x="8" y="76" width="12" height="4" rx="2" />
        {toggle(23, 73.5)}
        <rect className="d-soft" x="51" y="27" width="88" height="22" rx="4" />
        <rect className="d-soft" x="51" y="55" width="88" height="22" rx="4" />
      </> : place === 'top-left' ? <>
        <rect className="d-line" x="96" y="27" width="40" height="5" rx="2.5" />
        <rect className="d-line" x="30" y="27.5" width="14" height="4" rx="2" />
        {toggle(12, 25)}
        <rect className="d-soft" x="76" y="42" width="60" height="38" rx="4" />
        <rect className="d-soft" x="11" y="42" width="60" height="38" rx="4" />
      </> : <>
        <rect className="d-line" x="12" y="27" width="40" height="5" rx="2.5" />
        <rect className="d-line" x="104" y="27.5" width="14" height="4" rx="2" />
        {toggle(122, 25)}
        <rect className="d-soft" x="12" y="42" width="60" height="38" rx="4" />
        <rect className="d-soft" x="77" y="42" width="60" height="38" rx="4" />
      </>}
    </Frame>
  </svg>;
}

/** Step 3: a card dragged from outside onto the page. */
export function DragDrawing() {
  return <svg className="drawing" viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true">
    <Frame>
      <rect className="d-soft" x="31" y="4.5" width="106" height="11" rx="5.5" />
      <rect className="d-drop" x="44" y="28" width="92" height="52" rx="6" />
      <path className="d-arrow" d="M30 74 C 46 74, 58 66, 70 56" />
      <path className="d-arrow-head" d="M64.5 55.2 L71 55.5 L69.2 61.6" />
      <rect className="d-card" x="7" y="62" width="30" height="20" rx="4" />
      <path className="d-folder" d="M13 67.5h5l2 2h8.5v8H13z" />
    </Frame>
  </svg>;
}
