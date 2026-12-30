/**
 * A stage with its caption and playback controls. The main workspace and the
 * tutorial popup each own one.
 */
import { prettyText } from '../chem/format';
import { findTerms, lessonTitle, type TermMatch } from '../tutorial/glossary';
import { compile, type CompileOptions, type CompileResult } from '../engine/compile';
import type { Timeline } from '../engine/timeline';
import type { Lens } from '../engine/world';
import { StageView } from '../render/view';
import { icon } from './icons';
import { legendHtml, pairsLegendHtml, playSwatch } from './legend';
import { Player } from './player';

export interface Settings {
  lens: Lens;
  speed: number;
  /** "이어서 재생": after a step, go on to the next one by itself. */
  continuous: boolean;
  motion: boolean;
  /** How electrons are drawn (see DrawOptions.style). */
  style?: 'lines' | 'pairs';
  /** Which colour means which charge (DrawOptions.palette). */
  palette?: 'red-positive' | 'red-negative';
  /** The heat of a reaction shown at the moment it happens (DrawOptions.heat). */
  heat?: boolean;
  /** Whether the legend stands beside the stage where there is room for it (else it is behind its button there as well). */
  legend?: boolean;
}

/**
 * How a scene is laid out and drawn. 'pairs' is the way decided on (docs/plan/depiction.md 2.10):
 * electron pairs as pouches, charge as light, and every change of bonds one event forced by the
 * law behind it. 'lines' is the old way (bonds as lines, curved arrows), kept for `?style=lines`.
 */
export function compileOptions(style: Settings['style']): CompileOptions {
  return style === 'lines' ? {} : { tight: true, tangible: true, reach: 'firm', encounter: true, instant: true, clack: true, weight: true, follow: true, intact: true, solo: true, flow: true, whole: true, magnet: true, even: true };
}

/** What the forward button does on the last step. */
type EndAction = 'restart' | 'nextChapter';
const END: Record<EndAction, { icon: string; text: string; title: string }> = {
  restart: { icon: 'first', text: '처음부터', title: '첫 단계로 (→)' },
  nextChapter: { icon: 'nextChapter', text: '다음 장', title: '다음 장으로 (→)' },
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export class Viewer {
  readonly root: HTMLElement;
  readonly player = new Player();
  readonly view: StageView;
  tl: Timeline | null = null;
  src = '';
  /** What the forward button offers on the last step (the tutorial offers the next chapter while there is one). */
  endAction: () => EndAction = () => 'restart';
  onStep: ((k: number) => void) | null = null;
  onLoad: ((tl: Timeline | null) => void) | null = null;
  private settings: Settings;
  private caption: HTMLElement;
  private segs: HTMLElement;
  private count: HTMLElement;
  private prevBtn: HTMLButtonElement;
  private nextBtn: HTMLButtonElement;
  private legendBtn: HTMLButtonElement;
  private legendPop: HTMLElement;
  /** The legend beside the stage, where there is room for it (else it is behind the button). */
  private legendSide: HTMLElement;
  /** What a term in the caption means, shown when it is pressed (docs/plan/ui.md R15). */
  private termCard: HTMLElement;
  private terms: TermMatch[] = [];
  /** The caption as last written, so that it is written again only when it changes. */
  private captionKey = '';
  /** The lesson on the stage (in 학습): its own terms are not linked to it. */
  lessonShown: string | null = null;
  /** The legend beside the stage has been put away or brought back. */
  onLegend: ((shown: boolean) => void) | null = null;
  /** Go to a lesson (from a term's card). */
  openLesson: ((id: string) => void) | null = null;

  constructor(host: HTMLElement, settings: Settings) {
    this.settings = settings;
    host.innerHTML = `
      <div class="viewer is-empty">
        <div class="stage-box">
          <svg class="stage" role="img" aria-label="장면"></svg>
          <div class="legend-wrap">
            <button class="icon legend-btn" aria-label="범례" title="범례" aria-expanded="false">${icon('legend')}</button>
            <div class="legend-pop" role="dialog" aria-label="범례" hidden></div>
          </div>
        </div>
        <aside class="legend-side" aria-label="범례"></aside>
        <div class="dock">
          <div class="term-card" role="dialog" aria-label="용어" hidden></div>
          <p class="caption" aria-live="polite"><span class="text"></span><span class="sizer" aria-hidden="true"></span></p>
          <div class="pill">
            <div class="pg">
              <div class="segs" role="slider" aria-label="단계" title="눌러서 원하는 순간 보기" tabindex="0"></div>
              <span class="count"></span>
            </div>
            <div class="nav">
              <button class="icon" data-act="prev" aria-label="이전 단계" title="이전 단계 (←)">${icon('prev')}</button>
              <button class="lbl" data-act="replay" aria-label="다시 보기" title="이 단계 다시 보기 (R)">${icon('replay')}<span>다시 보기</span></button>
              <button class="lbl primary" data-act="next" aria-label="다음 단계" title="다음 단계 (→, 스페이스)"><span>다음</span>${icon('next')}</button>
            </div>
          </div>
        </div>
      </div>`;
    this.root = host.querySelector('.viewer')!;
    this.view = new StageView(host.querySelector('svg.stage') as unknown as SVGSVGElement);
    this.caption = host.querySelector('.caption')!;
    this.count = host.querySelector('.count')!;
    this.segs = host.querySelector('.segs')!;
    this.prevBtn = host.querySelector('[data-act="prev"]')!;
    this.nextBtn = host.querySelector('[data-act="next"]')!;
    this.legendBtn = host.querySelector('.legend-btn')!;
    this.legendPop = host.querySelector('.legend-pop')!;
    this.legendSide = host.querySelector('.legend-side')!;
    this.termCard = host.querySelector('.term-card')!;
    this.caption.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>('.term');
      if (!b) return;
      if (b.getAttribute('aria-expanded') === 'true') return this.hideTerm();
      this.showTerm(+b.dataset.i!, b);
    });
    this.termCard.addEventListener('click', (e) => {
      if (!(e.target as HTMLElement).closest('.tc-go')) return;
      const lesson = this.termCard.dataset.lesson;
      this.hideTerm();
      if (lesson) this.openLesson?.(lesson);
    });
    document.addEventListener('pointerdown', (e) => {
      const t = e.target as Element;
      if (!this.termCard.hidden && !this.termCard.contains(t) && !t.closest?.('.caption .term')) this.hideTerm();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.termCard.hidden) this.hideTerm();
    });
    this.legendBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      // (Where there is room for it beside the stage, it goes back there.)
      if (getComputedStyle(this.legendSide).getPropertyValue('--beside').trim() === '1') this.legendBeside(true, e.detail === 0);
      else this.showLegend(this.legendPop.hidden !== false);
    });
    for (const box of [this.legendPop, this.legendSide]) {
      box.addEventListener('click', (e) => {
        e.stopPropagation();
        if ((e.target as HTMLElement).closest('.lg-hide')) return this.legendBeside(false, e.detail === 0);
        const more = (e.target as HTMLElement).closest('.lg-more');
        if (!more) return;
        const all = box.classList.toggle('show-all');
        more.setAttribute('aria-pressed', String(all));
        more.textContent = all ? '이 장면 범례만 보기' : '전체 범례 보기';
      });
      // Marks that move on the stage move in their swatch while the pointer is on the row.
      box.addEventListener('pointerover', (e) => {
        const row = (e.target as Element).closest('.lg-list li');
        if (row && !row.contains(e.relatedTarget as Node)) playSwatch(row, true);
      });
      box.addEventListener('pointerout', (e) => {
        const row = (e.target as Element).closest('.lg-list li');
        if (row && !row.contains(e.relatedTarget as Node)) playSwatch(row, false);
      });
    }
    // Any press outside the panel closes it (some buttons stop their clicks from spreading).
    document.addEventListener('pointerdown', (e) => {
      const t = e.target as Node;
      if (!this.legendPop.hidden && !this.legendPop.contains(t) && !this.legendBtn.contains(t)) this.showLegend(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.legendPop.hidden) this.showLegend(false);
    });

    host.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((b) =>
      b.addEventListener('click', (e) => {
        const p = this.player;
        ({ prev: () => p.prev(), replay: () => p.replay(), next: () => p.next() })[b.dataset.act as 'prev']();
        // After a mouse press, keys go back to the page shortcuts instead of pressing this button again.
        if (e.detail > 0) b.blur();
      }),
    );
    this.bindScrub();
    this.setEnabled(false);
    this.segs.innerHTML = '<span class="seg"><i></i></span>';
    this.root.classList.toggle('no-legend', settings.legend === false);
    this.paintLegend();
    this.player.onChange = () => this.update();
    this.player.onStepEnter = (k) => {
      const step = this.tl?.steps[k];
      if (step?.lens) Object.assign(this.settings.lens, step.lens);
      this.onStep?.(k);
    };
  }

  /** Compile and show a script. Keeps the previous scene if the new one has errors. */
  load(src: string): CompileResult {
    const res = compile(src, compileOptions(this.settings.style));
    this.src = src;
    if (res.timeline) {
      this.tl = res.timeline;
      const open = this.settings.style !== 'lines';
      this.view.setTimeline(res.timeline, { bleed: open, roam: open });
      Object.assign(this.settings.lens, res.timeline.initial.lens);
      this.player.load(res.timeline);
      this.root.classList.remove('is-empty');
      this.setEnabled(true);
      this.buildSegs();
      this.update();
      if (!this.legendPop.hidden) this.showLegend(true);
      this.paintLegend();
      this.onLoad?.(res.timeline);
    }
    return res;
  }

  private legendNow(): string {
    const s = this.settings;
    return s.style === 'lines' ? legendHtml(this.tl, s.lens) : pairsLegendHtml(s.palette ?? 'red-positive', s.heat !== false, this.tl);
  }

  /** The legend beside the stage, for the scene and settings as they are now. */
  paintLegend(): void {
    this.legendSide.innerHTML = `<button class="icon lg-hide" aria-label="범례 숨기기" title="범례 숨기기">${icon('close')}</button>${this.legendNow()}`;
    this.legendSide.classList.remove('show-all');
  }

  /** Put away the legend beside the stage, which then has its room, or bring it back. `focus`: by the keyboard, which goes on from there. */
  legendBeside(shown: boolean, focus = false): void {
    this.settings.legend = shown;
    this.root.classList.toggle('no-legend', !shown);
    if (focus) (shown ? this.legendSide.querySelector<HTMLElement>('.lg-hide') : this.legendBtn)?.focus();
    this.onLegend?.(shown);
  }

  /** Open or close the legend behind the button; it is rebuilt from the current scene each time it opens. */
  showLegend(open: boolean): void {
    if (open) {
      this.legendPop.innerHTML = this.legendNow();
      this.legendPop.classList.remove('show-all');
    }
    this.legendPop.hidden = !open;
    this.legendBtn.setAttribute('aria-expanded', String(open));
  }

  clear(): void {
    this.tl = null;
    this.src = '';
    this.captionKey = '';
    this.hideTerm();
    this.caption.querySelector('.sizer')!.innerHTML = '';
    this.view.clear();
    this.player.unload();
    this.root.classList.add('is-empty');
    this.setEnabled(false);
    this.segs.innerHTML = '<span class="seg"><i></i></span>';
    this.paintLegend();
    this.onLoad?.(null);
  }

  /** How far (s) the time of the scene has fallen behind the clock on the wall. */
  private lag = 0;

  tick(dt: number, clock: number): void {
    this.player.speed = this.settings.speed;
    this.player.auto = this.settings.continuous;
    this.player.tick(dt);
    // (Where the time of the scene runs slowly, so does the stirring of the molecules.)
    this.lag += dt * (1 - this.player.pace);
    if (!this.tl) return;
    const m = this.settings.motion;
    this.view.draw(this.player.k, this.player.t, { lens: this.settings.lens, clock: m ? clock - this.lag : 0, motion: m, dt: m ? dt * this.player.pace : 0, ...this.drawn() });
    this.paintSegs();
  }

  /** Draw immediately at a position (tests, scrubbing while paused). */
  seek(k: number, t: number): void {
    this.player.seek(k, t);
    if (this.tl) this.view.draw(this.player.k, this.player.t, { lens: this.settings.lens, clock: 0, motion: false, ...this.drawn() });
    this.paintSegs();
  }

  /** Draw the current moment again (after a setting changed while paused). */
  redraw(): void {
    if (this.tl) this.seek(this.player.k, this.player.t);
    this.paintLegend();
    if (!this.legendPop.hidden) this.showLegend(true);
  }

  private drawn() {
    const s = this.settings;
    return s.style === 'lines'
      ? { style: 'lines' as const }
      : { style: 'pairs' as const, look: 'clear' as const, palette: s.palette, heat: s.heat !== false };
  }

  private setEnabled(on: boolean): void {
    this.root.querySelectorAll<HTMLButtonElement>('.pill button').forEach((b) => (b.disabled = !on));
    this.segs.tabIndex = on ? 0 : -1;
  }

  private buildSegs(): void {
    const n = this.tl?.steps.length ?? 0;
    // Every caption of the scene laid over one another, unseen: the box is as tall as the tallest,
    // so it does not grow and shrink (and the stage with it) from one step to the next.
    this.caption.querySelector('.sizer')!.innerHTML = (this.tl?.steps ?? []).map((s) => `<span>${esc(prettyText(s.text))}</span>`).join('');
    this.segs.innerHTML = Array.from({ length: n }, (_, i) => `<span class="seg" title="${i + 1}. ${esc(prettyText(this.tl!.steps[i].text))}"><i></i></span>`).join('');
  }

  private paintSegs(): void {
    const p = this.player;
    this.segs.querySelectorAll<HTMLElement>('.seg').forEach((el, i) => {
      const f = i < p.k ? 1 : i > p.k ? 0 : p.t;
      (el.firstElementChild as HTMLElement).style.transform = `scaleX(${f})`;
      el.classList.toggle('on', i === p.k);
    });
  }

  private bindScrub(): void {
    let dragging = false;
    const at = (e: PointerEvent) => {
      const segs = [...this.segs.querySelectorAll<HTMLElement>('.seg')];
      for (let i = 0; i < segs.length; i++) {
        const r = segs[i].getBoundingClientRect();
        if (e.clientX <= r.right + 3 || i === segs.length - 1) {
          return { k: i, t: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) };
        }
      }
      return null;
    };
    this.segs.addEventListener('pointerdown', (e) => {
      const hit = at(e);
      if (!hit) return;
      dragging = true;
      this.segs.setPointerCapture(e.pointerId);
      this.seek(hit.k, hit.t);
    });
    this.segs.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const hit = at(e);
      if (hit) this.seek(hit.k, hit.t);
    });
    const stop = () => (dragging = false);
    this.segs.addEventListener('pointerup', stop);
    this.segs.addEventListener('pointercancel', stop);
  }

  /** The caption, with its terms as buttons; written again only when it changes. */
  private writeCaption(shown: string): void {
    const key = `${this.lessonShown}|${shown}`;
    if (key === this.captionKey) return;
    this.captionKey = key;
    this.hideTerm();
    this.terms = findTerms(shown, this.lessonShown);
    let html = '';
    let at = 0;
    this.terms.forEach((m, i) => {
      html += esc(shown.slice(at, m.start));
      html += `<button type="button" class="term" data-i="${i}" aria-expanded="false" title="뜻 보기">${esc(shown.slice(m.start, m.end))}</button>`;
      at = m.end;
    });
    this.caption.querySelector('.text')!.innerHTML = html + esc(shown.slice(at));
  }

  /** What the term means and the lesson that teaches it, in a card above the caption. */
  private showTerm(i: number, b: HTMLButtonElement): void {
    const m = this.terms[i];
    if (!m) return;
    const e = m.entry;
    this.caption.querySelectorAll('.term[aria-expanded="true"]').forEach((x) => x.setAttribute('aria-expanded', 'false'));
    b.setAttribute('aria-expanded', 'true');
    this.termCard.dataset.lesson = e.lesson;
    this.termCard.innerHTML =
      `<p class="tc-term">${esc(e.term)}</p><p class="tc-meaning">${esc(e.meaning)}</p>` +
      `<button type="button" class="tc-go"><span>배우는 수업: ${esc(lessonTitle(e.lesson))}</span>${icon('next')}</button>`;
    this.termCard.hidden = false;
    // Over the stage, from the term's left edge, as far as the panel allows.
    const dock = this.termCard.parentElement!.getBoundingClientRect();
    const r = b.getBoundingClientRect();
    const w = this.termCard.offsetWidth;
    this.termCard.style.left = `${Math.max(0, Math.min(r.left - dock.left - 14, dock.width - w))}px`;
  }

  private hideTerm(): void {
    if (this.termCard.hidden) return;
    this.termCard.hidden = true;
    this.caption.querySelectorAll('.term[aria-expanded="true"]').forEach((x) => x.setAttribute('aria-expanded', 'false'));
  }

  private update(): void {
    const p = this.player;
    const step = this.tl?.steps[p.k];
    this.count.textContent = step ? `${p.k + 1} / ${p.n}` : '';
    this.writeCaption(prettyText(step ? step.text : (this.tl?.title ?? '')));
    this.segs.setAttribute('aria-valuetext', step ? `${p.n}단계 중 ${p.k + 1}단계` : '');

    // There is no step before the first one: the button rests instead of repeating the step.
    this.prevBtn.disabled = !this.tl || p.onFirst;

    // Forward: the next step, and on the last step whatever comes after the scene.
    const end = p.onLast ? this.endAction() : null;
    const key = end ?? 'next';
    if (this.nextBtn.dataset.state !== key) {
      this.nextBtn.dataset.state = key;
      const v = end ? END[end] : { icon: 'next', text: '다음', title: '다음 단계 (→, 스페이스)' };
      // An arrow that points back goes before the words, one that points ahead after them.
      this.nextBtn.innerHTML = end === 'restart' ? `${icon(v.icon)}<span>${v.text}</span>` : `<span>${v.text}</span>${icon(v.icon)}`;
      this.nextBtn.setAttribute('aria-label', end ? v.text : '다음 단계');
      this.nextBtn.title = v.title;
      this.nextBtn.classList.toggle('end', !!end);
    }
    this.paintSegs();
  }
}
