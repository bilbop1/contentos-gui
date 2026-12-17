/* Original storyboard plates. Every instance owns its paint IDs. */
const plates = (() => {
  let serial = 0;
  const repeat = (count, draw) => Array.from({ length: count }, (_, i) => draw(i)).join('');
  const path = (d, fill) => `<path d="${d}" fill="${fill}"/>`;
  const wheel = x => `<g transform="translate(${x} 129)">
    <circle r="47" fill="#121828"/><circle r="40" fill="#21283a" stroke="#464559" stroke-width="2"/>
    <circle r="32" fill="#101527" stroke="#eef2e7" stroke-width="3"/>
    <circle r="27" fill="#3e4554"/><circle r="24" fill="#151a26"/>
    ${repeat(8, n => `<path d="M-5 -6L-8 -29L-3 -30L2 -8Z" fill="#bcbcc0" transform="rotate(${n*45})"/>`)}
    <circle r="10" fill="#596075"/><circle r="5" fill="#1c1e2b"/>
    <path d="M-37 -26Q-6 -65 37 -26" fill="none" stroke="#fca773" stroke-width="2"/>
  </g>`;
  const car = (x,y,s,angle = 0) => `<g transform="translate(${x} ${y}) rotate(${angle}) scale(${s})">
    <ellipse cx="274" cy="170" rx="308" ry="14" fill="#110f20" opacity=".74"/>
    <path d="M7 66L124 53Q195 -10 300 4L390 61L505 80Q531 88 537 111L542 139L8 144L-4 113Z" fill="#171624"/>
    ${path('M0 65L104 49Q144 25 188 9Q214 1 273 2Q296 2 309 8L398 58Q470 65 512 80L535 103L522 110L538 117L540 140L480 140Q481 76 423 76Q374 76 372 134L155 139Q155 78 102 78Q48 78 47 134L0 125L-9 102Z','url(#paint)')}
    ${path('M-4 75L113 53Q151 30 192 16Q255 1 300 11L381 60L338 59L235 44Z','#111d32')}
    ${path('M142 48L198 19L221 16L209 48ZM218 49L231 15Q276 10 296 15L358 57Z','url(#glass)')}
    ${path('M227 49L275 13L287 14L240 50ZM314 56L330 44L336 47L323 58Z','#ffe1a3')}
    ${path('M-7 83L50 79L41 102L-9 101ZM163 113L340 102L328 121L165 130ZM486 119L536 114L533 134L493 131Z','#682337')}
    ${path('M-4 76L102 56L365 65L389 60L519 82L422 72L392 73L130 66L40 77Z','#ffd09b')}
    ${path('M11 62L9 47L-11 43L-12 35L57 33L71 39L39 46L29 58Z','#1f2334')}
    ${path('M-7 90L40 85L33 94L-7 97Z','#ff835a')}
    ${path('M475 81L513 86L529 99L502 99Z','#fff5c9')}
    ${path('M151 132L372 121L367 137L156 142ZM479 136L552 136L548 144L471 148Z','#2c2131')}
    <path d="M348 66Q367 80 343 122L183 130L186 65M207 68H231" fill="none" stroke="#8e2330" stroke-width="2"/>
    ${path('M325 55Q354 41 356 57L333 64Z','#262339')}
    <path d="M159 135L359 129M111 55L195 13L237 6" fill="none" stroke="#ffc890" stroke-width="3"/>
    ${wheel(102)}${wheel(425)}
  </g>`;
  const landscape = `
    <rect width="960" height="480" fill="url(#sky)"/>
    <circle cx="701" cy="141" r="135" fill="#ffad64" opacity=".54"/>
    <circle cx="701" cy="141" r="99" fill="#ffedaf"/>
    ${path('M0 53L197 49L255 69L332 73L5 77ZM0 92L188 96L410 103L109 107L0 100ZM505 143L736 138L821 129L960 128V142ZM788 43L960 28V49Z','#ffd594')}
    ${path('M0 173L85 129L121 121L161 130L183 119L292 172L370 146L408 148L454 132L553 174L625 172L696 211L843 156L917 164L960 139V320H0Z','#db7561')}
    ${path('M0 140L112 154L173 146L203 150L347 219L429 193L481 201L571 178L645 211L740 215L785 189L888 155L960 162V320H0Z','#995265')}
    ${path('M0 89L71 101L129 143L210 176L286 192L350 231L526 251L652 236L766 224L825 182L960 128V300H0Z','#543b59')}
    ${path('M0 149L58 168L127 169L223 216L401 258L565 272L802 241L904 186L960 170V319H0Z','#2b2a43')}
    ${repeat(16, i => `<path d="M${i*74-80} 262v26" stroke="#11182a" stroke-width="5"/>`)}
    <path d="M0 261H960M0 269H960" stroke="#ffc487" stroke-width="3"/>
    <path d="M0 275H960" stroke="#171927" stroke-width="9"/>
    <path d="M0 280H960V480H0Z" fill="url(#road)"/>
    ${path('M0 294H960V298H0ZM0 398L960 385V393L0 413Z','#f3bd8d')}
    ${path('M0 414L960 396V437L0 464Z','#c6463c')}
    ${repeat(7, i => path(`M${i*181-115} ${414-i*3.4}l101 -2l-83 46l-93 2Z`,'#f9cbaa'))}
    ${path('M0 468L960 438V480H0Z','#191c2e')}
    ${path('M0 330L306 331L0 337ZM660 318L960 309V314ZM752 352L960 349V352ZM39 377L218 375H311Z','#faa77d')}
  `;
  const dial = `
    <rect width="960" height="480" fill="#151c2e"/>
    <path d="M0 26L960 0V110L0 91Z" fill="url(#sky)"/>
    ${repeat(8,i=>path(`M${i*150-300} 425l157 -302h62l-150 308Z`,'#1a2434'))}
    <g transform="translate(480 292)">
      <circle r="245" fill="#273448" stroke="#101625" stroke-width="28"/>
      <circle r="219" fill="#161c2b" stroke="#ffb97e" stroke-width="6"/>
      ${repeat(49,i=>`<path d="M0 -205V${i%4?-193:-171}" stroke="${i>34?'#ff5f3a':'#faf0cb'}" stroke-width="${i%4?3:7}" transform="rotate(${i*5-120})"/>`)}
      ${repeat(7,i=>`<text x="${Math.sin((i*40-120)*Math.PI/180)*140}" y="${11-Math.cos((i*40-120)*Math.PI/180)*140}" text-anchor="middle" font-size="32" font-weight="bold" fill="#f7e5ca">${i*10}</text>`)}
      <path d="M-54 17L144 -143L-25 46Z" fill="#ff6236"/>
      <circle r="28" fill="#4d5666" stroke="#0c1021" stroke-width="9"/>
      <text y="95" font-size="19" letter-spacing="5" text-anchor="middle" fill="#ffce80">SECONDS</text>
    </g>`;
  const tunnel = `<rect width="960" height="480" fill="#111932"/>
    ${path('M0 412L446 240L960 396V480H0Z','#40435b')}
    ${repeat(8,i=>`<path d="M-84 373V260A600 500 0 0 1 1120 270V396" transform="translate(691 210) scale(${.72**i}) translate(-691 -210)" fill="none" stroke="#344365" stroke-width="16"/>`)}
    <path d="M0 235L658 215M960 240L690 215" stroke="#e48848" stroke-width="6"/>
    <path d="M0 480L680 214L960 438M0 325L680 214L960 302" stroke="#b8bfd1" stroke-width="5" fill="none"/>
    ${repeat(7,i=>`<ellipse cx="${680-672*.65**i}" cy="${215-177*.65**i}" rx="${48*.67**i}" ry="${13*.67**i}" fill="#ffbd6e"/>`)}
    <path d="M621 236V196A60 60 0 0 1 741 196V236Z" fill="#fff4c5"/>
    ${path('M0 301L522 310L0 325ZM43 336L495 315L0 345Z','#f03e39')}
    ${car(191,233,.94,-3)}`;
  const circuit = [
    () => landscape + car(177,189,1.05),
    () => dial,
    () => tunnel,
    () => landscape + path('M0 258Q907 280 0 408V480H960V368Q956 260 0 258','#1a2131') +
      '<path d="M0 259Q1073 270 0 439M0 270Q898 279 -15 406" stroke="#ffcd8e" fill="none" stroke-width="7"/>' +
      '<path d="M0 259Q1140 280 0 463" stroke="#dc5345" stroke-dasharray="78 46" fill="none" stroke-width="18"/>' + car(327,239,.72,-12),
    () => landscape + path('M706 279L745 279L895 480H732Z','url(#check)') +
      path('M0 362L950 278H960V480H0Z','#1a193355') + car(-386,89,2.27)
  ];
  const leaf = (x,y,scale,angle) => `<g transform="translate(${x} ${y}) rotate(${angle}) scale(${scale})">
    ${path('M0 0Q-101 -85 0 -177Q93 -72 0 0','#347463')}
    ${path('M0 0Q-101 -85 0 -177L-3 -59Z','#1b5245')}
    <path d="M0 0V-156M0 -88L32 -111M0 -60L-32 -106" stroke="#aabc77" stroke-width="3"/>
  </g>`;
  const citrus = (x,y,scale) => `<g transform="translate(${x} ${y}) rotate(18) scale(${scale})">
    <path d="M0 -63Q6 -53 22 -49C80 -24 48 49 8 59Q0 79 -9 61C-71 44 -60 -44 -17 -49Q-6 -51 0 -63" fill="url(#lemon)"/>
    ${repeat(12,i=>`<circle cx="${20+15*Math.sin(i)}" cy="${i*6-32}" r="2" fill="#e18927"/>`)}
  </g>`;
  const garden = (i) => `
    <rect width="960" height="480" fill="#d5e9de"/>
    <path d="M0 296L960 55V480H0Z" fill="#f8edcf"/>
    <path d="M-14 143L960 162M242 0V480M734 0V480" stroke="#fff9e8" stroke-width="28"/>
    <path d="M0 418H960V480H0Z" fill="#c29475"/>
    <g transform="translate(480 240) scale(${[1,2,2.7,1.23][i]}) translate(${[-480,-552,-372,-475][i]} ${[-240,-178,-162,-170][i]})">
      <path d="M466 375Q436 160 591 63M468 286L329 119M475 210L642 156" stroke="#655436" stroke-width="11" fill="none"/>
      ${leaf(365,163,.8,-62)}${leaf(468,280,.8,-94)}${leaf(389,190,1,-14)}${leaf(589,69,.69,75)}
      ${leaf(551,99,.78,-41)}${leaf(615,169,.82,105)}${leaf(475,254,.62,122)}
      ${citrus(561,198,1.12)}${citrus(369,201,.74)}
      ${path('M339 332H568L539 447H370Z','#ba603e')}${path('M339 332H464L455 447H370Z','#db8153')}
      ${path('M325 322H577V355H325Z','#ec9968')}
      ${i===3?leaf(568,89,.48,26)+leaf(569,87,.36,-5):''}
    </g>`;
  return (brand, art) => {
    const prefix = 'plate' + (++serial) + '-';
    const body = art === -1 ?
      '<rect width="960" height="480" fill="#252836"/><path d="M35 89V35H138M35 391V445H138M925 89V35H822M925 391V445H822M434 240H526M480 194V286" stroke="#979daa" fill="none" stroke-width="3"/>' :
      brand === 0 ? circuit[art]() : garden(art);
    const gradient = (id, colors) => `<linearGradient id="${id}" x2="0" y2="1">${colors.map((color,i) =>
      `<stop offset="${i/(colors.length-1)}" stop-color="${color}"/>`).join('')}</linearGradient>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 480" aria-hidden="true" focusable="false">
      <defs>${gradient('sky',['#e57864','#ffaf63','#ffe4a1','#ff9b59'])}
        ${gradient('road',['#5e4659','#342f43','#1e2335'])}
        ${gradient('paint',['#ffb870','#ff6638','#f53924','#9b1621'])}
        ${gradient('glass',['#40516a','#799497'])}
        ${gradient('lemon',['#fff7a1','#ffdf4e','#ffa029'])}
        <pattern id="check" width="36" height="36" patternUnits="userSpaceOnUse">
          <rect width="36" height="36" fill="#fff8da"/><path d="M0 0H18V18H0ZM18 18H36V36H18Z" fill="#111622"/>
        </pattern>
      </defs>${body}</svg>`.replaceAll('id="', 'id="' + prefix).replaceAll('url(#','url(#' + prefix);
  };
})();
if (typeof module !== 'undefined') module.exports = plates;
