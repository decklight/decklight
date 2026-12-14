// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · speaker
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // speaker: slide 4 is a talk about markup. A build whose words are a tag,
    // a terminal whose commands hold < and >, notes that mix formatting with
    // a tag of the kind notes have no use for; the speaker view shows the
    // words as words.
    if (HARNESS_MODE === 'speaker') {
      const cast = { decklightCast: 1, meta: { shell: 'zsh', cols: 80, rows: 10, prompt: '$ ' }, steps: [
        { cmd: 'cat <<EOF', output: [[0, 'ok']], exit: 0 },
        { cmd: 'echo <b>hi</b>', output: [[0, 'hi']], exit: 0 },
        { cmd: `printf '%s' <<< "${'z'.repeat(80)}"`, output: [[0, 'z']], exit: 0 },
      ] };
      document.querySelectorAll('.decklight > section')[3].innerHTML = `<h2>Four &lt;b&gt;</h2>
        <p data-build>&lt;img src="x" class="spk-planted"&gt; and &lt;b&gt;bold&lt;/b&gt;</p>
        <div class="terminal" data-cast-inline="#spk-cast" data-mode="step"></div>
        <script type="application/json" id="spk-cast">${JSON.stringify(cast).replace(/</g, '\\u003c')}<\/script>
        <aside class="notes"><p>Say <em>this</em> &lt;b&gt;plainly&lt;/b&gt;.</p><p>[click]</p><p>Then <img src="x" class="spk-planted"> <strong>that</strong>.</p></aside>`;
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'speaker') {
      // the previews inside the speaker view load this page again: they
      // are the deck, not the harness
      if (params.has('embedded')) return;
      // The speaker view (PRESENTING) is written into a window the deck
      // opens; here that window is a frame, with the deck as its opener.
      const frame = document.createElement('iframe');
      frame.style.cssText = 'position:fixed;left:0;top:0;width:1100px;height:700px;visibility:hidden';
      document.body.append(frame);
      frame.contentWindow.opener = window;
      window.open = () => frame.contentWindow;
      await settle();
      deck.goto(4, 0);
      await settle();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true, cancelable: true }));
      const pop = () => frame.contentDocument;
      await until(() => pop()?.querySelectorAll('#steps .step').length >= 4);
      const steps = pop()?.querySelector('#steps');
      const labels = [...(steps?.children ?? [])].map((n) => n.textContent);
      r.popupWritten = !!steps;
      // every step is a span of text, and nothing else
      r.stepsAreOnlySpans = !!steps && steps.children.length === 4
        && [...steps.children].every((n) => n.tagName === 'SPAN' && n.classList.contains('step') && n.children.length === 0);
      r.noTagInTheSteps = !!steps && !steps.querySelector('img, b');
      r.markupReadsAsText = labels[0] === '1. <img src="x" class="spk-planted"> and <b>bold</b>';
      r.commandWhole = labels[1] === '2. $ cat <<EOF' && labels[2] === '3. $ echo <b>hi</b>';
      // a recorded command is cut where an element's text is
      r.longCommandCut = labels[3] === `4. ${`$ printf '%s' <<< "${'z'.repeat(80)}"`.slice(0, 60)}`;
      // the notes keep their formatting and lose the tag they had no use for
      const notes = pop()?.querySelector('#notes');
      r.notesKeepFormatting = !!notes?.querySelector('.seg em') && !!notes?.querySelector('.seg strong')
        && /Say this <b>plainly<\/b>\./.test(notes?.textContent ?? '');
      r.notesDropTheImage = !!notes && !notes.querySelector('img');
      r.notesCueBetween = notes?.querySelectorAll(':scope > .cue').length === 1;
      // the step on now is marked as the deck steps
      press('ArrowRight');
      await settle();
      r.nowFollowsTheDeck = pop()?.querySelector('#steps .step.now')?.textContent?.startsWith('1. ') === true;
      // the script view: every slide's title and notes, as text
      frame.contentWindow.__decklightSpeakerScript(true);
      await settle();
      const sc = [...(pop()?.querySelectorAll('#notes .sc-title') ?? [])].map((n) => n.textContent);
      r.scriptTitleAsText = sc.includes('4 · Four <b>') && !pop()?.querySelector('#notes .sc-title b');
      r.scriptNoImage = !pop()?.querySelector('#notes img');
      r.PASS = r.popupWritten && r.stepsAreOnlySpans && r.noTagInTheSteps && r.markupReadsAsText && r.commandWhole && r.longCommandCut
        && r.notesKeepFormatting && r.notesDropTheImage && r.notesCueBetween && r.nowFollowsTheDeck && r.scriptTitleAsText && r.scriptNoImage;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
