// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · chartdata
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.

// chartdata: a bar chart as an author writes one (a number spelled 80.50,
// a key no chart reads, a build, a style), and a scatter beside it
const CD_BAR = `<div class="chart cd-bar" data-chart="bar" data-title="Latency" data-build="draw" style="max-width:70%">
        <script type="application/json">
        { "labels": ["v1", "v2", "v3"],
          "series": [ { "name": "p50", "data": [120, 80.50, 45] } ],
          "x-from": "grafana" }
        <\/script>
      </div>`;
const CD_SCATTER = `<div class="chart cd-scatter" data-chart="scatter"><script type="application/json">{ "series": [ { "name": "a", "points": [[1, 2], [3, 4]] } ] }<\/script></div>`;
// and a chart whose value is a word: no grid can show it
const CD_ODD = `<div class="chart cd-odd" data-chart="bar"><script type="application/json">{ "labels": ["a"], "series": [ { "data": ["many"] } ] }<\/script></div>`;
// and a forecast (CHARTS, #1189): a line dashed from now, a band round it, a marker
const CD_FORECAST = `<div class="chart cd-fc" data-chart="line"><script type="application/json">{ "labels": ["Mon", "Tue", "Wed"], "now": "Tue", "series": [ { "name": "load", "data": [1, 2, 3], "dashFrom": "Tue", "band": { "low": [1, 2, 2], "high": [1, 2, 4] }, "markers": [{ "at": "Wed", "label": "spike" }] } ] }<\/script></div>`;
const CD_FILE = { 1: CD_BAR, 2: CD_SCATTER, 3: CD_ODD, 4: CD_FORECAST };
engineMode({
  // before init, once storage is primed
  setup() {
    if (HARNESS_MODE === 'chartdata') {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Charts</h2>
      ${CD_BAR}
      ${CD_SCATTER}
      ${CD_ODD}
      ${CD_FORECAST}
      </section>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'chartdata') {
      // PRESENTING_EDITING, the inspector's Data tab (SPEC CHARTS): a chart's
      // numbers as a grid read from the FILE, every edit drawn on the slide
      // at once and written in place (quiet, this page's id) once the typing
      // pauses, one POST a burst; the file's bytes kept around each change;
      // a bad number marked and written nowhere; a scatter is a note and the
      // HTML editor, never a broken grid; locked, the grid only reads.
      const I = '.decklight-inspector';
      const q = (s) => document.querySelector(`${I} ${s}`);
      const fire = (el, type) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      const posts = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/content'));
      const chart = () => document.querySelector('.cd-bar');
      const svgOf = () => chart().querySelector(':scope > svg.chart-svg');
      const cell = (row, col) => q(`.dg-cell[data-row="${row}"][data-col="${col}"]`);
      const type = (input, v) => { if (document.activeElement !== input) input.focus(); input.value = v; input.dispatchEvent(new Event('input', { bubbles: true })); };
      const key = (el, k, opts = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts }));
      const pause = async () => { for (let i = 0; i < 20; i++) await settle(); };
      await settle();
      deck.goto(5);
      await settle();
      fire(chart().querySelector('.chart-bar'), 'click');
      await settle();
      r.chartSelected = RT.selection?.()?.top === chart();
      press('i');
      await settle();
      const tabs = [...document.querySelectorAll(`${I} .ins-tab`)].map((b) => b.dataset.tab).join(',');
      r.dataTabBesideTheOthers = tabs.startsWith('info,colors,type,data') && !q('.ins-tab[data-tab="data"]').disabled;
      q('.ins-tab[data-tab="data"]').click();
      await until(() => cell(0, 0));
      r.readFromTheFile = CALLS.get.some((u) => u.includes('/deck/edit/element/source?slide=5&index=1'));
      r.gridShown = cell(-1, 0)?.value === 'p50' && cell(0, -1)?.value === 'v1' && cell(2, -1)?.value === 'v3'
        && cell(1, 0)?.value === '80.50' && q('.dg-title')?.value === 'Latency' && q('.dg-seg-btn[aria-checked="true"]')?.dataset.type === 'bar';

      // a burst of typing in one cell: drawn at every keystroke, written once
      const before = svgOf();
      const h0 = Number(before.querySelectorAll('.chart-bar')[1].getAttribute('height'));
      for (const v of ['2', '21', '210']) type(cell(1, 0), v);
      r.redrawnAtOnce = svgOf() !== before && Number(svgOf().querySelectorAll('.chart-bar')[1].getAttribute('height')) > h0;
      r.buildKeptOnTheRedraw = svgOf().getAttribute('data-build') === 'draw' && !chart().hasAttribute('data-build');
      r.notPostedWhileTyping = posts().length === 0;
      await pause();
      const first = posts()[0]?.body;
      r.oneBurstOnePost = posts().length === 1 && first.slide === 5 && first.index === 1 && first.quiet === true && typeof first.from === 'string';
      const want1 = CD_BAR.replace('80.50', '210');
      r.postedExactly = first?.html === want1;

      // a bad number: marked, not drawn, not written (the 4 on the way to 4x5
      // neither: the cell keeps what it held); Esc puts the cell back
      const bar3 = () => Number(svgOf().querySelectorAll('.chart-bar')[2].getAttribute('height'));
      const h45 = bar3();
      type(cell(2, 0), '4');
      const shrank = bar3() < h45;
      type(cell(2, 0), '4x5');
      r.badMarked = shrank && cell(2, 0).classList.contains('dg-bad') && cell(2, 0).getAttribute('aria-invalid') === 'true' && bar3() === h45;
      key(cell(2, 0), 'Escape');
      r.escPutsTheCellBack = cell(2, 0).value === '45' && !cell(2, 0).classList.contains('dg-bad') && !!document.querySelector(I)
        && RT.selection?.()?.top === chart();
      await pause();
      r.badNotWritten = posts().length === 1;

      // a spreadsheet's keys: Enter goes down, Tab across and on to the next row
      cell(0, 0).focus();
      key(cell(0, 0), 'Enter');
      const down = document.activeElement === cell(1, 0);
      key(cell(1, 0), 'Tab');
      r.enterAndTabWalk = down && document.activeElement === cell(2, -1);

      // a row: below the cell the caret is in, a 0 in every series, its own write
      q('.dg-add-row').click();
      await settle();
      const want2 = want1.replace('"v3"]', '"v3", "label 4"]').replace('45]', '45, 0]');
      r.addRowPosted = posts().length === 2 && posts()[1].body.html === want2;
      r.addRowDrawn = svgOf().querySelectorAll('.chart-cat').length === 4 && document.activeElement === cell(3, -1);

      // a series, named in its header cell
      q('.dg-add-series').click();
      await settle();
      const want3 = want2.replace('[120, 210, 45, 0] } ]', '[120, 210, 45, 0] }, { "name": "series 2", "data": [0, 0, 0, 0] } ]');
      r.addSeriesPosted = posts().length === 3 && posts()[2].body.html === want3;
      r.addSeriesDrawn = svgOf().querySelectorAll('.chart-series').length === 2 && svgOf().querySelectorAll('.chart-legend').length === 2;
      type(cell(-1, 1), 'p99');
      cell(-1, 1).blur();
      await settle();
      const want4 = want3.replace('"series 2"', '"p99"');
      r.renamePosted = posts().length === 4 && posts()[3].body.html === want4 && svgOf().querySelectorAll('.chart-legend')[1]?.textContent === 'p99';
      r.pieTakesOneSeries = q('.dg-seg-btn[data-type="pie"]').disabled && q('.dg-seg-btn[data-type="donut"]').disabled;

      // the type: drawn as a line at once, data-chart written, every other attribute the file's
      q('.dg-seg-btn[data-type="line"]').click();
      await settle();
      const want5 = want4.replace('data-chart="bar"', 'data-chart="line"');
      r.typePosted = posts().length === 5 && posts()[4].body.html === want5 && want5.includes('data-build="draw" style="max-width:70%"');
      r.typeDrawn = chart().getAttribute('data-chart') === 'line' && !!svgOf().querySelector('.chart-line') && !svgOf().querySelector('.chart-bar')
        && q('.dg-seg-btn[aria-checked="true"]')?.dataset.type === 'line';
      r.unknownKeyKept = posts()[4]?.body.html.includes('"x-from": "grafana"');

      // its shape and its legend (CHARTS): drawn at once, written as data-aspect and "legend"
      const seg = (key, v) => q(`.dg-seg[data-key="${key}"] .dg-seg-btn[data-value="${v}"]`);
      r.shapeAndLegendShown = seg('aspect', '16:9')?.getAttribute('aria-checked') === 'true' && seg('legend', 'auto')?.getAttribute('aria-checked') === 'true';
      seg('aspect', '1:1').click();
      await settle();
      const want6 = want5.replace('data-chart="line"', 'data-chart="line" data-aspect="1:1"');
      r.shapePosted = posts().length === 6 && posts()[5].body.html === want6;
      r.shapeDrawn = chart().getAttribute('data-aspect') === '1:1' && svgOf().getAttribute('viewBox') === '0 0 640 640'
        && seg('aspect', '1:1')?.getAttribute('aria-checked') === 'true';
      const legends = svgOf().querySelectorAll('.chart-legend').length;
      seg('legend', 'off').click();
      await settle();
      r.legendPosted = posts().length === 7 && /"x-from": "grafana",\s*"legend": false/.test(posts()[6].body.html);
      r.legendDrawn = legends > 0 && svgOf().querySelectorAll('.chart-legend').length === 0 && seg('legend', 'off')?.getAttribute('aria-checked') === 'true';

      // locked: the selection lets go, the picker still inspects, and the grid only reads, saying why
      window.__es.emit('lock', { locked: true });
      await settle();
      q('.ins-pick').click();
      fire(chart().querySelector('.chart-line'), 'click');
      await settle();
      q('.ins-tab[data-tab="data"]')?.click();
      await until(() => cell(0, 0));
      r.lockedReadsOnly = !!cell(0, 0) && cell(0, 0).readOnly && q('.dg-add-row').disabled && /locked/.test(q('.dg-readonly')?.textContent ?? '');
      window.__es.emit('lock', { locked: false });
      await settle();

      // a scatter is x / y pairs per series, its axis titles fields (CHARTS)
      const pt = (si, pi, axis) => q(`.dg-pt[data-series="${si}"][data-point="${pi}"][data-axis="${axis}"]`);
      const scatterSvg = () => document.querySelector('.cd-scatter > svg.chart-svg');
      fire(document.querySelector('.cd-scatter .chart-dot'), 'click');
      await settle();
      if (!document.querySelector(I)) press('i');
      await settle();
      q('.ins-tab[data-tab="data"]')?.click();
      await until(() => pt(0, 0, 0));
      r.scatterAsPairs = pt(0, 0, 0)?.value === '1' && pt(0, 0, 1)?.value === '2' && pt(0, 1, 1)?.value === '4'
        && q('.dg-name')?.value === 'a' && q('.dg-axis[data-axis="x"]')?.value === '' && !q('.dg-add-row')
        && q('.dg-seg-btn[data-type="scatter"]')?.getAttribute('aria-checked') === 'true';
      const before5 = posts().length;
      const svg0 = scatterSvg();
      const typePt = (input, v) => { input.focus(); input.value = v; input.dispatchEvent(new Event('input', { bubbles: true })); };
      typePt(pt(0, 1, 1), '40');
      r.scatterDrawnAtOnce = scatterSvg() !== svg0;
      typePt(q('.dg-axis[data-axis="x"]'), 'load');
      await pause();
      const sp = posts().slice(before5);
      // leaving the point for the axis field writes the point: two writes, the file's bytes kept around each change
      r.scatterOneBurst = sp.length === 2 && sp.every((x) => x.body.index === 2)
        && sp[1].body.html === CD_SCATTER.replace('[3, 4]] } ] }', '[3, 40]] } ], "x": "load" }');
      q('.dg-add-point').click();
      await settle();
      r.scatterPointAdded = !!pt(0, 2, 0) && posts().length === before5 + 3 && /\[3, 40\], \[3, 40\]/.test(posts().at(-1).body.html);
      typePt(pt(0, 0, 0), 'x1');
      r.scatterBadMarked = pt(0, 0, 0).classList.contains('dg-bad');
      pt(0, 0, 0).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await pause();
      r.scatterBadNotWritten = posts().length === before5 + 3;

      // a forecast's band and markers are columns of its series (CHARTS, #1189): low and
      // high after its values, a tick a row for its markers, each edit drawn and written
      const fc = () => document.querySelector('.cd-fc');
      const edge = (row, part) => q(`.dg-cell[data-row="${row}"][data-col="0"][data-part="${part}"]`);
      const tick = (row) => q(`.dg-mark[data-row="${row}"][data-col="0"]`);
      q('.ins-tab[data-tab="info"]')?.click();
      await settle();
      fire(fc().querySelector('.chart-dot'), 'click');
      await settle();
      if (!document.querySelector(I)) press('i');
      await settle();
      q('.ins-tab[data-tab="data"]')?.click();
      await until(() => edge(0, 'high'));
      r.fcBandColumns = edge(2, 'high')?.value === '4' && edge(2, 'low')?.value === '2' && edge(2, 'value')?.value === '3'
        && [...document.querySelectorAll(`${I} .dg-part-head`)].map((x) => x.textContent).join(',') === 'value,low,high,◆'
        && !!q('.dg-del-band') && !q('.dg-add-band');
      r.fcMarkerTicked = tick(2)?.checked === true && tick(0)?.checked === false && q('.dg-mark-label[data-row="2"]')?.value === 'spike';
      const before6 = posts().length;
      const bandD = () => fc().querySelector('.chart-band')?.getAttribute('d');
      const d0 = bandD();
      type(edge(2, 'high'), '9');
      r.fcBandDrawnAtOnce = !!d0 && bandD() !== d0;
      await pause();
      r.fcBandWritten = posts().length === before6 + 1 && posts().at(-1).body.index === 4 && posts().at(-1).body.html.includes('"high": [1, 2, 9]');
      tick(0).click();
      await settle();
      r.fcMarkerAdded = posts().length === before6 + 2 && posts().at(-1).body.html.includes('{ "at": "Mon" }')
        && fc().querySelectorAll('.chart-marker').length === 2 && document.activeElement === q('.dg-mark-label[data-row="0"]');
      r.fcDashedDrawn = !!fc().querySelector('.chart-line.chart-dashed') && !!fc().querySelector('.chart-now');

      // the rest of a forecast is picked, never typed as JSON (CHARTS, #1189): the now rule and
      // its words, the threshold and its words, where each line turns dashed, a band series;
      // each one change drawn at once and one POST
      const pick = (sel, v) => { sel.focus(); sel.value = v; sel.dispatchEvent(new Event('change', { bubbles: true })); };
      const nowSel = () => q('select[data-key="now"]'), dashSel = () => q('select[data-key="dash-0"]');
      const ruleWords = () => [...fc().querySelectorAll('.chart-rule-label')].map((t) => t.textContent);
      r.fcRulesShown = nowSel()?.value === '1' && [...nowSel().options].map((o) => o.textContent).join() === 'none,Mon,Tue,Wed'
        && q('.dg-threshold-y')?.value === '' && q('.dg-threshold-label')?.disabled === true && q('.dg-now-label')?.disabled === false
        && dashSel()?.value === '1' && !q('select[data-key="dash-1"]') && /dashed from/.test(q('.dg-foot')?.textContent ?? '');
      const before7 = posts().length;
      const nowX = () => fc().querySelector('.chart-now')?.getAttribute('x1');
      const x0 = nowX();
      pick(nowSel(), '2');
      await settle();
      r.fcNowPicked = nowX() !== x0 && posts().length === before7 + 1 && posts().at(-1).body.html.includes('"now": "Wed"')
        && document.activeElement === nowSel() && nowSel().value === '2';
      type(q('.dg-now-label'), 'to');
      type(q('.dg-now-label'), 'today');
      r.fcNowWordsDrawn = ruleWords().includes('today');
      await pause();
      r.fcNowWordsWritten = posts().length === before7 + 2 && posts().at(-1).body.html.includes('"now": { "at": "Wed", "label": "today" }');
      const y = q('.dg-threshold-y');
      type(y, '2x');
      r.fcThresholdBadMarked = y.classList.contains('dg-bad') && !fc().querySelector('.chart-threshold');
      type(y, '2.5');
      r.fcThresholdDrawn = !!fc().querySelector('.chart-threshold') && !y.classList.contains('dg-bad') && q('.dg-threshold-label').disabled === false;
      type(q('.dg-threshold-label'), 'alert');
      await pause();
      r.fcThresholdWritten = posts().length === before7 + 4 && posts().at(-2).body.html.includes('"threshold": { "y": 2.5 }') && posts().at(-1).body.html.includes('"threshold": { "y": 2.5, "label": "alert" }')
        && ruleWords().includes('alert');
      pick(dashSel(), '');
      await settle();
      r.fcSolid = !fc().querySelector('.chart-dashed') && posts().length === before7 + 5 && !posts().at(-1).body.html.includes('dashFrom');
      pick(dashSel(), '0');
      await settle();
      r.fcDashedFromMon = !!fc().querySelector('.chart-line.chart-dashed') && posts().length === before7 + 6
        && posts().at(-1).body.html.includes('"dashFrom": "Mon"') && dashSel().value === '0';
      const bands = () => fc().querySelectorAll('.chart-band').length;
      const b0 = bands();
      q('.dg-add-band-series').click();
      await settle();
      r.fcBandSeriesAdded = bands() === b0 + 1 && posts().length === before7 + 7
        && posts().at(-1).body.html.includes('{ "name": "range", "type": "band", "band": { "low": [1, 2, 3], "high": [1, 2, 3] } }')
        && !!edge(0, 'low') && !!q('.dg-cell[data-row="0"][data-col="1"][data-part="low"]') && !q('select[data-key="dash-1"]')
        && document.activeElement === q('.dg-cell[data-row="0"][data-col="1"][data-part="low"]');
      // a row renamed carries the now and the dash it named
      type(q('.dg-cell[data-row="0"][data-col="-1"]'), 'Monday');
      await pause();
      r.fcRefsFollowRename = posts().at(-1).body.html.includes('"dashFrom": "Monday"') && dashSel().value === '0';

      // a chart no grid can show (a value that is a word): a note and the HTML editor, never a broken grid
      q('.ins-tab[data-tab="info"]')?.click();
      await settle();
      fire(document.querySelector('.cd-odd .chart-broken') ?? document.querySelector('.cd-odd'), 'click');
      await settle();
      q('.ins-tab[data-tab="data"]')?.click();
      await until(() => q('.dg-note'));
      r.scatterIsANote = /not a number/.test(q('.dg-note')?.textContent ?? '') && !q('.dg-cell') && !!q('.dg-html');
      q('.dg-html')?.click();
      await until(() => document.querySelector('.decklight-editor'));
      r.scatterOpensTheHtmlEditor = !!document.querySelector('.decklight-editor');

      r.PASS = r.chartSelected && r.dataTabBesideTheOthers && r.readFromTheFile && r.gridShown && r.redrawnAtOnce && r.buildKeptOnTheRedraw
        && r.notPostedWhileTyping && r.oneBurstOnePost && r.postedExactly && r.badMarked && r.escPutsTheCellBack && r.badNotWritten
        && r.enterAndTabWalk && r.addRowPosted && r.addRowDrawn && r.addSeriesPosted && r.addSeriesDrawn && r.renamePosted
        && r.pieTakesOneSeries && r.typePosted && r.typeDrawn && r.unknownKeyKept
        && r.shapeAndLegendShown && r.shapePosted && r.shapeDrawn && r.legendPosted && r.legendDrawn
        && r.lockedReadsOnly && r.scatterAsPairs && r.scatterDrawnAtOnce && r.scatterOneBurst && r.scatterPointAdded
        && r.scatterBadMarked && r.scatterBadNotWritten && r.scatterIsANote
        && r.fcBandColumns && r.fcMarkerTicked && r.fcBandDrawnAtOnce && r.fcBandWritten && r.fcMarkerAdded && r.fcDashedDrawn
        && r.fcRulesShown && r.fcNowPicked && r.fcNowWordsDrawn && r.fcNowWordsWritten && r.fcThresholdBadMarked && r.fcThresholdDrawn
        && r.fcThresholdWritten && r.fcSolid && r.fcDashedFromMon && r.fcBandSeriesAdded && r.fcRefsFollowRename
        && r.scatterOpensTheHtmlEditor;
    }
    return true;
  },
});
