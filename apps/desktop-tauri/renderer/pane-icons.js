// WinCMux 공통 아이콘: 20단위 그리드, 둥근 선 끝/모서리.
// 평행선 중심 간격은 3.5 이상으로 유지해 16~18px에서도 선이 뭉치지 않게 한다.
// 기본 선 두께(1.7)는 속성이라 CSS(.pane-btn-icon-svg, .icon-control, .viewer-icon-button 등)가 있으면 CSS가 우선한다.
const paneSvgAttrs = `viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"`;
const paneSvg = body => `<svg ${paneSvgAttrs} width="16" height="16">${body}</svg>`;
const paneFill = `fill="currentColor" stroke="none"`;

// 새로고침·업데이트 확인용 두 화살표(순환) 아이콘. 세션 재시작(restart)과 구분하며 18px로 표시한다.
const paneSyncSvg = `<svg ${paneSvgAttrs} class="pane-icon-sync" width="18" height="18"><path d="M4.3 9.2A6 6 0 0 1 15.2 6.4M15.6 3v3.6h-3.6M15.7 10.8A6 6 0 0 1 4.8 13.6M4.4 17v-3.6h3.6"/></svg>`;

const paneDetachSvg = paneSvg(`<path d="M8 6.5H6a3.5 3.5 0 0 0 0 7h2M12 6.5h2a3.5 3.5 0 0 1 0 7h-2"/>`);

const paneIcon = Object.freeze({
  dataTable: paneSvg('<rect x="2" y="3" width="16" height="14" rx="2"/><path d="M2 8h16M2 12.5h16M8 8v9"/>'),
  dataSchema: paneSvg('<ellipse cx="10" cy="5" rx="6.5" ry="2.8"/><path d="M3.5 5v10a6.5 2.8 0 0 0 13 0V5M3.5 10a6.5 2.8 0 0 0 13 0"/>'),
  dataRaw: paneSvg('<path d="M3 4h14M3 8h10M3 12h14M3 16h7"/>'),
  draftTransfer: paneSvg('<path d="M9 4H4a1.5 1.5 0 0 0-1.5 1.5v10A1.5 1.5 0 0 0 4 17h10a1.5 1.5 0 0 0 1.5-1.5V11M8 12 17 3m-6 0h6v6"/>'),
  // 스크롤·레이아웃
  imageImport: paneSvg('<rect x="2" y="3" width="16" height="14" rx="2"/><circle cx="7" cy="8" r="1.5"/><path d="M3 15l4-4 3 3 4-5 4 5"/>'),
  gitBranch: paneSvg('<circle cx="5" cy="4" r="2"/><circle cx="15" cy="5" r="2"/><circle cx="5" cy="16" r="2"/><path d="M5 6v8m10-7c0 6-10 3-10 7"/>'),
  compareFiles: paneSvg('<rect x="2" y="3" width="16" height="14" rx="2"/><path d="M10 3v14M4.5 10h3m5-1h3m-1.5-1.5v3"/>'),
  scrollTop: paneSvg(`<path d="M5 4h10M10 16V7.5M6.5 11 10 7.5l3.5 3.5"/>`),
  scrollBottom: paneSvg(`<path d="M5 16h10M10 4v8.5M6.5 9 10 12.5 13.5 9"/>`),
  sidebar: paneSvg(`<rect x="3" y="4" width="14" height="12" rx="2.5"/><path d="M8 4v12"/>`),
  fontDown: paneSvg(`<path d="M3.5 15 8 5l4.5 10M5.3 11.2h5.4M13 13h5"/>`),
  fontUp: paneSvg(`<path d="M3.5 15 8 5l4.5 10M5.3 11.2h5.4M15.5 10.5v5M13 13h5"/>`),
  splitRight: paneSvg(`<rect x="3" y="4" width="14" height="12" rx="2.5"/><path d="M10 4v12M13.5 8v4M11.5 10h4"/>`),
  splitDown: paneSvg(`<rect x="3" y="4" width="14" height="12" rx="2.5"/><path d="M3 10h14M10 11.4v3.2M8.4 13h3.2"/>`),
  equalize: paneSvg(`<rect x="3" y="4" width="14" height="12" rx="2.5"/><path d="M10 4v12M10 10h7"/>`),
  movePane: paneSvg(`<path d="M10 3v14M3 10h14M7.5 5.5 10 3l2.5 2.5M7.5 14.5 10 17l2.5-2.5M5.5 7.5 3 10l2.5 2.5M14.5 7.5 17 10l-2.5 2.5"/>`),
  auto: paneSvg(`<path d="M3 7V5.5A2.5 2.5 0 0 1 5.5 3H7M13 3h1.5A2.5 2.5 0 0 1 17 5.5V7M17 13v1.5a2.5 2.5 0 0 1-2.5 2.5H13M7 17H5.5A2.5 2.5 0 0 1 3 14.5V13"/><rect x="7.5" y="7.5" width="5" height="5" rx="1.2"/>`),
  expand: paneSvg(`<path d="m5.5 8 4.5 4.5L14.5 8"/>`),
  floatInput: paneSvg(`<path d="M10 4H4v12h12v-6M9 11l7-7m-5 0h5v5"/>`),
  dockInput: paneSvg(`<rect x="2" y="3" width="16" height="14" rx="2"/><path d="M2 12h16"/>`),
  expandInput: paneSvg(`<path d="M12 4h4v4m0-4-5 5M8 16H4v-4m0 4 5-5"/>`),

  // 세션 상태·정지/닫기
  start: paneSvg(`<path d="M7 5.4c0-.8.9-1.3 1.6-.8l6.2 4.1c.6.4.6 1.2 0 1.6l-6.2 4.1c-.7.5-1.6 0-1.6-.8z" ${paneFill}/>`),
  pause: paneSvg(`<path d="M7 5v10m6-10v10"/>`),
  restart: paneSvg(`<path d="M15.5 9.5a5.5 5.5 0 1 1-1.7-4"/><path d="M14 2.5v3.5h3.5"/>`),
  restore: paneSvg(`<path d="M4.5 9.5a5.5 5.5 0 1 0 1.7-4"/><path d="M6 2.5V6H2.5M10 7v3.2l2 1.3"/>`),
  sessions: paneSvg(`<path d="M8 5.5h8.5M8 10h8.5M8 14.5h5.5"/><circle cx="4.5" cy="5.5" r="1" ${paneFill}/><circle cx="4.5" cy="10" r="1" ${paneFill}/><circle cx="4.5" cy="14.5" r="1" ${paneFill}/>`),
  closeSession: paneSvg(`<rect x="3" y="4" width="14" height="12" rx="2.5"/><rect x="7.5" y="8" width="5" height="4" rx="1" ${paneFill}/>`),
  closePane: paneSvg(`<rect x="3" y="4" width="14" height="12" rx="2.5"/><path d="m7.8 7.8 4.4 4.4m0-4.4-4.4 4.4"/>`),
  close: paneSvg(`<path d="m6 6 8 8m0-8-8 8"/>`),
  hidePane: paneSvg(`<path d="M2.5 10S5.3 5 10 5s7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5z"/><path d="m4 4 12 12"/>`),
  quick: paneSvg(`<path d="M11.5 3 5 11h5l-1 6 6.5-8h-5z"/>`),
  more: paneSvg(`<circle cx="4.8" cy="10" r="1.3" ${paneFill}/><circle cx="10" cy="10" r="1.3" ${paneFill}/><circle cx="15.2" cy="10" r="1.3" ${paneFill}/>`),

  // 폴더·파일·그룹
  folder: paneSvg(`<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h3.2c.4 0 .8.2 1.1.5L10 7h5.5A1.5 1.5 0 0 1 17 8.5v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5z"/>`),
  folderAdd: paneSvg(`<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h3.2c.4 0 .8.2 1.1.5L10 7h5.5A1.5 1.5 0 0 1 17 8.5v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5z"/><path d="M10 9.7v4.6M7.7 12h4.6"/>`),
  files: paneSvg(`<path d="M5.5 3h5.8L16 7.7v7.8a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 4 15.5v-11A1.5 1.5 0 0 1 5.5 3z"/><path d="M11 3.2V7.5h4.5M7.5 11.5h5"/>`),
  group: paneSvg(`<path d="M10 2.8 17 6.3l-7 3.5-7-3.5z"/><path d="m3 10.3 7 3.5 7-3.5M3 14l7 3.5 7-3.5"/>`),
  container: paneSvg(`<rect x="3" y="5" width="14" height="10" rx="2"/><path d="M7.7 5v10M12.3 5v10"/>`),
  trash: paneSvg(`<path d="M4 5.5h12M8 5.5V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M5.6 5.5l.8 10a1.5 1.5 0 0 0 1.5 1.5h4.2a1.5 1.5 0 0 0 1.5-1.5l.8-10M8.5 9v4.5m3-4.5v4.5"/>`),
  save: paneSvg(`<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H13l3 3v8.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 4 15.5z"/><path d="M7 4v3.5h5.5V4M7 17v-5h6v5"/>`),
  skills: paneSvg(`<path d="M4 3.5h12v13H5.5A1.5 1.5 0 0 1 4 15z"/><path d="M4 15a1.5 1.5 0 0 1 1.5-1.5H16M9 3.5v6l2-1.5 2 1.5v-6"/>`),

  // 연결 대상: SSH · Docker · MCP
  ssh: paneSvg(`<rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="m6 8 2.5 2L6 12m4.5.5H14"/>`),
  docker: paneSvg(`<path d="M2.5 11.5h15a6.5 6.5 0 0 1-6.5 5H9a6.5 6.5 0 0 1-6.5-5z"/><path d="M4.5 11.5V8H15v3.5M8 8v3.5m3.5-3.5v3.5M8 4.5h3.5V8"/>`),
  mcp: paneSvg(`<circle cx="4.5" cy="10" r="1.8"/><circle cx="15.5" cy="4.8" r="1.8"/><circle cx="15.5" cy="15.2" r="1.8"/><path d="m6.2 9.2 7.6-3.5m-7.6 5.1 7.6 3.5"/>`),
  unplugged: paneSvg(`<path d="M7 3v3m6-3v3M5.5 6.5h9V10a4.5 4.5 0 0 1-9 0z"/><path d="M10 14.5V17"/><path d="m3.5 3.5 13 13"/>`),
  detach: paneDetachSvg,
  power: paneDetachSvg,
  link: paneSvg(`<path d="m7.8 12.2 4.4-4.4"/><path d="m8.8 5.6 1.2-1.2a3 3 0 0 1 4.2 4.2L13 9.8m-7 .4-1.2 1.2a3 3 0 0 0 4.2 4.2l1.2-1.2"/>`),

  // 대화·계정·설정·키보드
  conversation: paneSvg(`<path d="M5.5 4h9A2.5 2.5 0 0 1 17 6.5v5a2.5 2.5 0 0 1-2.5 2.5H10l-3.5 3v-3h-1A2.5 2.5 0 0 1 3 11.5v-5A2.5 2.5 0 0 1 5.5 4z"/><path d="M6.5 7.3h7m-7 3.2h4"/>`),
  account: paneSvg(`<circle cx="10" cy="6" r="3"/><path d="M3.5 17c0-3 2.9-5 6.5-5s6.5 2 6.5 5"/>`),
  settings: paneSvg(`<path d="M4 6h5.5m4.5 0h2M4 14h2m4.5 0H16"/><circle cx="11.7" cy="6" r="2.2"/><circle cx="8.3" cy="14" r="2.2"/>`),
  keyboard: paneSvg(`<rect x="2.5" y="4.5" width="15" height="11" rx="2.5"/><path d="M5.5 8h.01M8.5 8h.01M11.5 8h.01M14.5 8h.01M6.5 12h7"/>`),
  display: paneSvg(`<rect x="2.5" y="3.5" width="15" height="10" rx="2"/><path d="M10 13.5V17m-3-.01h6"/>`),
  bell: paneSvg(`<path d="M4.5 13.5h11l-1.3-2V8.3a4.2 4.2 0 0 0-8.4 0v3.2z"/><path d="M8.2 17h3.6"/>`),
  clock: paneSvg(`<circle cx="10" cy="10" r="7"/><path d="M10 6.3V10l2.5 1.8"/>`),
  bothAgents: paneSvg(`<circle cx="7" cy="6" r="2.5"/><path d="M2.5 16v-1.5a4.5 4.5 0 0 1 9 0V16m2-12a2.5 2.5 0 0 1 0 5m1 2a4 4 0 0 1 3 4v1"/>`),
  claude: paneSvg(`<path d="M10 3v3.5m0 7V17M3 10h3.5m7 0H17M5.1 5.1l2.4 2.4m5 5 2.4 2.4M5.1 14.9l2.4-2.4m5-5 2.4-2.4"/><circle cx="10" cy="10" r="2.2"/>`),
  cursorAgent: paneSvg(`<path d="m4 3 13 8-6 1-3 5z"/>`),
  codex: paneSvg(`<path d="m4.5 6 5 4-5 4M11 14.5h4.5"/>`),
  code: paneSvg(`<path d="m7 5-5 5 5 5m6-10 5 5-5 5m-4 2 2-14"/>`),

  // 입력·복사·검색·편집
  search: paneSvg(`<circle cx="8.5" cy="8.5" r="5.2"/><path d="m12.4 12.4 4.1 4.1"/>`),
  folderFocus: paneSvg(`<path d="M2 6V3h4m8 0h4v3M2 14v3h4m8 0h4v-3M5.5 13.5V6.4H9l1.5 1.7h4v5.4z"/>`),
  folderUp: paneSvg(`<path d="M3 15h9a2 2 0 0 0 2-2V4m-4 4 4-4 4 4"/>`),
  tree: paneSvg(`<rect x="7" y="2" width="6" height="5" rx="1"/><path d="M10 7v3m-6 3v-3h12v3"/><rect x="1.5" y="13" width="5" height="4.5" rx="1"/><rect x="13.5" y="13" width="5" height="4.5" rx="1"/>`),
  folderSaved: paneSvg(`<path d="M2 5a1 1 0 0 1 1-1h5l2 2h7a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/><path d="m7 11 2 2 4-4"/>`),
  paste: paneSvg(`<rect x="7" y="2" width="6" height="4" rx="1"/><path d="M7 4H4v12h3m6-12h2v2"/><rect x="9" y="8.5" width="8" height="9" rx="1"/>`),
  filter: paneSvg(`<path d="M3.5 4.5h13L11.5 10.5V16L8.5 17.5v-7z"/>`),
  copy: paneSvg(`<rect x="7" y="7" width="9.5" height="10" rx="2"/><path d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v7A1.5 1.5 0 0 0 5.5 14H7"/>`),
  composeMessage: paneSvg('<path d="M5 3.5h10a2.5 2.5 0 0 1 2.5 2.5v6a2.5 2.5 0 0 1-2.5 2.5H9L5 17v-2.5A2.5 2.5 0 0 1 2.5 12V6A2.5 2.5 0 0 1 5 3.5Z"/><path d="M6.5 8h7M6.5 11h4"/>'),
  composeCommand: paneSvg('<path d="m4 5 5 5-5 5m6 0h6"/>'),
  composeQueue: paneSvg('<path d="M3 5h13M3 10h7M3 15h5m6-4v6m-3-3h6"/>'),
  send: paneSvg(`<path d="M10 16V4.5M5.5 9 10 4.5 14.5 9"/>`),
  insert: paneSvg(`<path d="M10 3v10m-4-4 4 4 4-4M4.5 16.5h11"/>`),
  install: paneSvg(`<path d="M10 3.5v9m-3-3 3 3 3-3M4 12.5v4h12v-4"/>`),
  edit: paneSvg(`<path d="m4 16 .7-3.6 8.7-8.7a1.6 1.6 0 0 1 2.2 0l.7.7a1.6 1.6 0 0 1 0 2.2L7.6 15.3z"/><path d="m11.8 5.4 2.8 2.8"/>`),
  info: paneSvg(`<circle cx="10" cy="10" r="7.5"/><circle cx="10" cy="6.4" r="1" ${paneFill}/><path d="M9 9.5h1v4h1"/>`),
  plug: paneSvg(`<path d="M7 2.5v4m6-4v4m-8.5 0h11M5.5 7v2.5a4.5 4.5 0 0 0 9 0V7M10 14v3.5"/>`),
  profile: paneSvg(`<circle cx="10" cy="6.2" r="3.3"/><path d="M3.8 17v-1.2c0-2.8 2.5-4.1 6.2-4.1s6.2 1.3 6.2 4.1V17"/>`),
  add: paneSvg(`<path d="M10 4v12M4 10h12"/>`),
  addCircle: paneSvg(`<circle cx="10" cy="10" r="7"/><path d="M10 6.8v6.4M6.8 10h6.4"/>`),
  subtract: paneSvg(`<path d="M4 10h12"/>`),
  back: paneSvg(`<path d="M15 10H5m4-4-4 4 4 4"/>`),
  pagePrevious: paneSvg(`<path d="m12 5-5 5 5 5"/>`),
  pageNext: paneSvg(`<path d="m8 5 5 5-5 5"/>`),
  pin: paneSvg(`<path d="M11 2.5 17.5 9l-2 1-3 3 .4 2.6-1.1 1.1-8.5-8.5 1.1-1.1L7 7.5l3-3zM7.5 12.5 3 17"/>`),
  readAll: paneSvg(`<path d="m2.5 10.5 3.5 3.5 7-8"/><path d="m9.5 14.3 1 1.2 6.5-8"/>`),
  modeTerminal: paneSvg(`<rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="m6 8 2.5 2L6 12m4.5.5H14"/>`),
  modeTeam: paneSvg(`<circle cx="7" cy="7" r="2.8"/><path d="M2.5 16.5c0-3 2-4.8 4.5-4.8s4.5 1.8 4.5 4.8M12.6 4.4a2.8 2.8 0 0 1 0 5.2M14 12c1.9.4 3.5 1.9 3.5 4.5"/>`),
  refresh: paneSyncSvg,
  sync: paneSyncSvg,
  // 기본 지정·로그인(프로필 관리)
  star: paneSvg(`<path d="M10 3.2 11.9 8h5.1l-4.1 3.1 1.5 4.9L10 13.2 5.6 16l1.5-4.9L3 8h5.1z"/>`),
  login: paneSvg(`<circle cx="8" cy="7" r="2.6"/><path d="M3.5 15.5c0-2.6 2-4.2 4.5-4.2"/><path d="M12.2 9.2h5.3m-2.1-2.1 2.1 2.1-2.1 2.1"/>`),

  // 목록 보기 밀도
  viewSimple: paneSvg(`<path d="M4 10h12"/>`),
  viewCompact: paneSvg(`<path d="M4 7h12M4 13h8"/>`),
  viewDetail: paneSvg(`<path d="M4 5h12M4 10h9M4 15h6"/>`)
});

const paneIconMarkup = name => paneIcon[name];

function updateComposerSubmit(button, caption, action) {
  caption.textContent = action;
  button.title = action;
  button.setAttribute("aria-label", action);
  const icon = action === "대기열에 추가" ? "composeQueue" :
    action === "예약 전송" ? "clock" : action === "CLI 명령 실행" ? "composeCommand" : "send";
  if (button.dataset.actionIcon === icon) return;
  button.dataset.actionIcon = icon;
  button.innerHTML = paneIcon[icon];
  button.append(caption);
}

for (const button of document.querySelectorAll("[data-viewer-icon], [data-composer-icon]")) {
  button.insertAdjacentHTML("afterbegin", paneIconMarkup(button.dataset.viewerIcon ?? button.dataset.composerIcon));
}

// 로컬 상단 툴바·사이드바의 직접 삽입 SVG는 data-pane-icon으로 선언한다. svg 자리표시자는 class를 유지한 채 교체한다.
for (const node of document.querySelectorAll("[data-pane-icon]")) {
  const markup = paneIconMarkup(node.dataset.paneIcon);
  if (!markup) continue;
  if (node.localName !== "svg") { node.insertAdjacentHTML("afterbegin", markup); continue; }
  const template = document.createElement("template");
  template.innerHTML = markup;
  const icon = template.content.firstElementChild;
  if (node.getAttribute("class")) icon.setAttribute("class", node.getAttribute("class"));
  node.replaceWith(icon);
}
