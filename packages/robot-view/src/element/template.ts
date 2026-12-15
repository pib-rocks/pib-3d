export const SHADOW_STYLES = `
  :host {
    display: block;
    position: relative;
    width: 100%;
    height: 100%;
    color-scheme: dark;
    font: 13px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    background: #0d1117;
    color: #e6edf3;
  }
  * { box-sizing: border-box; }
  .host-root { position: relative; width: 100%; height: 100%; overflow: hidden; }
  canvas { display: block; width: 100%; height: 100%; }

  .hud { position: absolute; inset: 0; pointer-events: none; }
  .hud > * { pointer-events: auto; }

  #panel { position: absolute; top: 16px; left: 16px; bottom: 16px; width: 302px;
    background: rgba(22, 27, 34, 0.92); border: 1px solid #30363d; border-radius: 10px;
    display: flex; flex-direction: column; overflow: hidden;
    backdrop-filter: blur(6px); box-shadow: 0 10px 30px rgba(0,0,0,.45); }
  #panel.hidden { display: none; }

  header b { color: #e6edf3; font-weight: 600; }

  #panel header { padding: 10px 12px; border-bottom: 1px solid #30363d; }
  #panel header .pose-bar {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }
  #panel header .pose-bar button { width: 100%; }
  #panel header .pose-bar #pose-select {
    background: #141821;
    border: 1px solid #232938;
    border-radius: 6px;
    color: #c8d0e0;
    font-size: 11px;
    padding: 5px 6px;
    width: 100%;
    grid-column: 1 / -1;
    font: inherit;
  }
  #panel header .pose-bar #pose-select:focus-visible {
    outline: 1px solid #388bfd;
    outline-offset: 2px;
  }
  button { font: inherit; font-size: 11.5px; color: #e6edf3; background: #21262d;
    border: 1px solid #30363d; border-radius: 6px; padding: 5px 9px; cursor: pointer; }
  button:hover { background: #30363d; border-color: #484f58; }
  button.on { background: #1f6feb; border-color: #388bfd; }
  button.danger { background: #3d1214; border-color: #f85149; color: #ffa198; }
  button.danger:hover { background: #67060c; }

  .j.pending .name { color: #e3b341; }
  .j.pending .val { color: #e3b341; }

  /* Notices (stale live data, command guard, consistency) are overlays over the canvas: they
     used to sit in the panel's flow and pushed the whole slider list down on every toggle. */
  #notices {
    position: absolute;
    top: 16px;
    left: calc(302px + (100% - 302px) / 2);
    transform: translateX(-50%);
    width: min(520px, calc(100% - 334px - 160px));
    display: flex;
    flex-direction: column;
    gap: 8px;
    pointer-events: none;
    z-index: 4;
  }
  #notices > div {
    display: none;
    padding: 8px 10px;
    border: 1px solid #9e6a03;
    border-radius: 6px;
    background: #2d2103;
    color: #e3b341;
    font-size: 11px;
    line-height: 1.5;
    text-align: center;
  }
  #notices > div.on { display: block; }
  #joints { overflow-y: auto; padding: 4px 12px 16px; flex: 1; }
  #joints h2 { font-size: 11px; text-transform: uppercase; letter-spacing: .9px;
    color: #8b949e; margin: 14px 0 6px; font-weight: 600; }
  .j { margin: 0 0 6px; border-radius: 8px; }
  /* The focus ring belongs to the whole row: on the input it cut through the label line and
     left the delta line outside. */
  .j:focus-within { outline: 1px solid #e10072; outline-offset: 2px; }
  .j .row { display: flex; justify-content: space-between; gap: 8px; align-items: baseline;
    flex-wrap: nowrap; }
  .j .name { font-size: 11.5px; color: #c9d1d9; overflow: hidden; text-overflow: ellipsis;
    white-space: nowrap; flex: 1; min-width: 0; }
  .j .temp, .j .curr, .j .val { font-variant-numeric: tabular-nums; font-size: 11px; color: #58a6ff;
    white-space: nowrap; text-align: right; }
  .j .temp { min-width: 40px; display: none; }
  .j .curr { min-width: 48px; }
  .j .val { min-width: 62px; }
  #joints.has-temp-col .j .temp { display: block; }
  .j .temp.amber { color: #e3b341; }
  .j .temp.red { color: #f85149; }
  .j .slider { position: relative; margin: 2px 0 0; }
  .j .track { position: absolute; left: 0; right: 0; top: 50%; height: 4px; margin-top: -2px;
    background: #3f5c8a; border-radius: 2px; pointer-events: none; overflow: hidden; }
  .j .track .fill { position: absolute; left: 0; top: 0; bottom: 0; width: 0;
    background: #e10072; border-radius: 2px; }
  .j .track .mark.soll { position: absolute; top: -3px; width: 2px; height: 10px;
    background: #f0f6fc; border-radius: 1px; display: none; transform: translateX(-1px); }
  .j .track .mark.soll.on { display: block; }
  /* The delta line belongs to every row's height. It used to appear only on the row being
     dragged, which grew that row by 16 px and pushed every slider below it; reserving the
     line keeps all rows the same height, and the trimmed row margins pay most of the space. */
  .j .cmd-delta { display: block; min-height: 12px; line-height: 12px; font-size: 10px;
    color: #8b949e; text-align: right; margin: 0; }
  .j .cmd-delta.on { color: #e3b341; }
  /* Without appearance: none on the input itself the browser paints its own slider on top of the
     custom rail - that is why the knob stayed dark and the rail light. */
  .j input[type=range] { -webkit-appearance: none; appearance: none; display: block;
    width: 100%; margin: 0; height: 18px; accent-color: transparent; border-radius: 9px;
    background: transparent; position: relative; z-index: 1; }
  .j input[type=range]::-webkit-slider-runnable-track { -webkit-appearance: none; background: transparent;
    height: 16px; margin: 1px 0; border: none; }
  .j input[type=range]::-moz-range-track { background: transparent; height: 18px; border: none; }
  .j input[type=range]:focus-visible { outline: none; }
  /* pib's slider palette: pink thumb and pink fill on the dark blue rail. */
  /* Cerebra's own sliders: a plain pink knob, no dark ring - at 12 px a 2 px near-black border
     left almost nothing of the colour and the knob read as a black dot. */
  /* The knob is centred by the track box: 18 px track, 16 px knob, no vertical offset. A
     margin here pushed the circle above the rail line. */
  .j input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; width: 16px; height: 16px;
    border-radius: 50%; background: #e10072; border: none; margin: 0;
    box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.25); cursor: grab; }
  .j input[type=range]::-moz-range-thumb { width: 16px; height: 16px; border-radius: 50%;
    background: #e10072; border: none; box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.25);
    cursor: grab; }
  .j input[type=range]:focus { outline: none; }
  .j.active { border-left: 2px solid #1f6feb; margin-left: -8px; padding-left: 6px; }
  .j.active .name { color: #79c0ff; }

  #ik-status {
    position: absolute;
    left: 12px;
    bottom: 44px;
    padding: 4px 10px;
    border-radius: 6px;
    background: rgba(13, 17, 23, 0.82);
    border: 1px solid #30363d;
    font-size: 12px;
    color: #c9d1d9;
    pointer-events: none;
  }
  #ik-status.edge { border-color: #d8a33a; color: #f0c674; }
  #ik-status.unavailable { border-color: #f85149; color: #ff8b84; }
  #stats { position: absolute; top: 16px; right: 16px; text-align: right; font-size: 11px;
    color: #8b949e; background: rgba(22,27,34,.85); border: 1px solid #30363d;
    border-radius: 8px; padding: 8px 11px; pointer-events: none; }
  #stats b { color: #e6edf3; }
  #hint { position: absolute; bottom: 14px; left: 50%; transform: translateX(-50%);
    font-size: 11px; color: #6e7681; pointer-events: none; }

  #joint-hud {
    position: absolute;
    left: calc(302px + (100% - 302px) / 2);
    bottom: 14px;
    transform: translateX(-50%);
    background: rgba(18, 22, 31, 0.94);
    border: 1px solid #3d568c;
    border-radius: 8px;
    padding: 8px 14px;
    display: flex;
    align-items: center;
    gap: 12px;
    z-index: 6;
    min-width: 280px;
  }
  #joint-hud[hidden] { display: none !important; }
  #joint-hud .name { font-size: 11.5px; color: #c9d1d9; flex: 1; min-width: 0;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #joint-hud .val { font-variant-numeric: tabular-nums; font-size: 11px; color: #58a6ff;
    min-width: 48px; text-align: right; }
  #joint-hud .hint { font-size: 10px; color: #6e7681; white-space: nowrap; }
  #joint-hud input[type=range] { flex: 1; min-width: 100px; accent-color: #e10072; }

  #info { border-top: 1px solid #30363d; padding: 8px 12px 10px; font-size: 11px;
    max-height: 40%; overflow-y: auto; display: none; }
  #info.show { display: block; }
  .irow { display: flex; justify-content: space-between; gap: 10px; margin-bottom: 3px; }
  .irow span { color: #8b949e; }
  .irow b { color: #c9d1d9; font-weight: 500; text-align: right; word-break: break-all; }
  #info summary { cursor: pointer; color: #58a6ff; list-style: none; margin-top: 4px; }
  #info summary::-webkit-details-marker { display: none; }
  #info summary::before { content: '▸ '; }
  #info details[open] summary::before { content: '▾ '; }
  #info-list { margin: 4px 0 0; color: #8b949e; font-size: 10.5px; line-height: 1.5;
    word-break: break-all; }
  #tip { position: fixed; pointer-events: none; background: rgba(22,27,34,.95);
    border: 1px solid #30363d; border-radius: 6px; padding: 3px 7px; font-size: 11px;
    color: #e6edf3; display: none; z-index: 10; }
  #loading { position: absolute; inset: 0; display: grid; place-content: center; gap: 10px;
    background: #0d1117; text-align: center; z-index: 5; }
  #loading .bar { width: 320px; height: 4px; background: #21262d; border-radius: 3px; overflow: hidden; }
  #loading .bar i { display: block; height: 100%; width: 0; background: #1f6feb; transition: width .15s; }
  #loading .txt { font-size: 12px; color: #8b949e; }
  #loading .err { color: #f85149; max-width: 460px; font-size: 12px; white-space: pre-wrap; }
`;

export const SHADOW_HTML = `
  <div class="host-root" id="wrap">
    <canvas part="canvas"></canvas>
    <div id="notices">
      <div id="consistency" hidden></div>
      <div id="guard" hidden></div>
      <div id="live-stale" hidden></div>
      <div id="pose-status" hidden></div>
    </div>
    <div class="hud">
      <aside id="panel">
        <header>
          <div class="pose-bar">
            <button type="button" data-action="startup">Startup/Resting</button>
            <button type="button" data-action="calibration">Calibration</button>
            <select id="pose-select" data-action="pose-select" aria-label="Gespeicherte Posen">
              <option value="">Pose wählen …</option>
            </select>
          </div>
        </header>
        <div id="joints"></div>
        <div id="info">
          <div class="irow"><span>Bauteil</span><b id="info-link">–</b></div>
          <div class="irow"><span>Gelenk</span><b id="info-joint">–</b></div>
          <details>
            <summary><span id="info-summary">Teile</span></summary>
            <div id="info-list"></div>
          </details>
        </div>
      </aside>
      <div id="tip"></div>
      <div id="ik-status" hidden></div>
      <div id="stats">wird geladen …</div>
      <div id="hint">Bauteil anklicken: Gelenk wählen · Maus ziehen: drehen · Rad: zoomen · Rechte Taste: verschieben</div>
      <div id="joint-hud" hidden>
        <span id="joint-hud-name" class="name"></span>
        <input id="joint-hud-slider" type="range" min="-180" max="180" step="1" value="0">
        <span id="joint-hud-val" class="val"></span>
        <span class="hint" title="Halten Sie Strg gedrückt und ziehen Sie mit der Maus im 3D-Bereich">Ctrl+Drag</span>
      </div>
    </div>
    <div id="loading">
      <div class="txt" id="load-txt">Modell wird geladen …</div>
      <div class="bar"><i id="load-bar"></i></div>
      <div class="err" id="load-err"></div>
    </div>
  </div>
`;