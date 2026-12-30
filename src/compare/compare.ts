/**
 * The same reaction drawn two ways, side by side and in step. Right: what has just been changed
 * and is under review. Left: the state just before that change (older ways are in the menu).
 */
import '../render/stage.css';
import './compare.css';
import { CHAPTERS, sceneOf } from '../tutorial/chapters';
import { EXAMPLES } from '../tutorial/examples';
import { prettyText } from '../chem/format';
import { icon } from '../ui/icons';
import { passed } from '../engine/timeline';
import { Stage } from './stage';
import { PAIRS_LAW, pairsKeyRows, type Palette } from '../ui/pairs-key';

const ACID = `scene "염화수소가 물에 녹을 때"
stage solution
crowd H2O in water 30
mol w = H2O at 330,310
mol a = HCl at 640,310

step "염화수소(HCl)의 H는 조금 +를 띠어요. 물 분자의 비공유 전자쌍(−)이 이 H에 끌려서, 두 분자가 서로 다가가요"
  approach w.O a.H
step "물 분자의 O에 있던 전자쌍이 HCl의 H로 끌려가 새 O–H 결합이 돼요. 이 전자쌍이 H–Cl 결합의 전자쌍을 밀어내고, 밀려난 전자쌍은 Cl에 남아요"
  transfer a.H to w.O
step "HCl의 H+가 물 분자로 옮겨 가 하이드로늄 이온(H3O+)과 염화 이온(Cl-)이 생겼어요. 둘레의 물 분자가 전하에 끌려 와 두 이온을 둘러싸요"
  solvate all
`;
// Solids. An ionic solid from its first pair of ions on, and a piece of metal that gives electrons to ions.
const SOLID = `scene "염화 은 고체가 생길 때"
stage solution
crowd H2O in water 28
mol a1 = Ag+ at 300,220
mol b1 = Cl- at 470,250
mol a2 = Ag+ at 690,200
mol b2 = Cl- at 640,400
mol a3 = Ag+ at 280,420
mol b3 = Cl- at 420,430

step "물속에 은 이온(Ag+)과 염화 이온(Cl-)이 세 개씩 녹아 있어요"
  solvate all
step "은 이온(Ag+)과 염화 이온(Cl-)이 서로 끌려, 물 분자를 떨치고 만나 고체가 돼요"
  precipitate using a1 b1 as s
step "물에 녹아 있던 은 이온과 염화 이온 한 쌍이 염화 은(AgCl) 고체에 끌려 붙어요"
  precipitate using a2 b2 onto s
step "은 이온과 염화 이온이 고체에 더 붙을수록 염화 은(AgCl) 고체가 커져요"
  precipitate using a3 b3 onto s
`;
const METAL = `scene "아연 조각과 은 이온"
stage solution
crowd H2O in water 26
metal m = Zn at 420,330 3x2
mol a1 = Ag+ at 640,200
mol a2 = Ag+ at 700,330

step "아연 조각이 은 이온(Ag+)이 녹아 있는 물에 들어 있어요. 금속의 바깥 전자는 조각 전체에 퍼져 있어요"
  note m "아연 조각"
  solvate a1
  solvate a2
step "은 이온(Ag+) 둘이 아연 조각의 전자(−)에 끌려 표면에 닿아요"
  land a1 a2 on m3
step "아연 조각의 전자가 표면에 닿은 은 이온(Ag+)으로 하나씩 끌려가요. 전자를 얻은 은은 금속이 되어 표면에 붙어요"
  hop m4.Zn -> a1.Ag
  hop m4.Zn -> a2.Ag
  join a1 a2 to m
step "아연 조각에서 전자 둘이 빠져나가면, 아연 원자 하나가 이온(Zn2+)이 되어 물속으로 나와요"
  leave m4 from m
`;
const chapter = (id: string) => sceneOf(CHAPTERS.find((c) => c.id === id)!.script);
const example = (id: string) => EXAMPLES.find((x) => x.id === id)!.script;
const SCENES: { id: string; name: string; src: string }[] = [
  { id: 'lime', name: '석회 동굴', src: example('limestone') },
  { id: 'acid', name: '산: HCl과 물', src: ACID },
  { id: 'base', name: '염기: NH₃와 물', src: chapter('base-nh3') },
  { id: 'neutral', name: '중화', src: chapter('neutralization') },
  { id: 'subst', name: '치환', src: chapter('substitution') },
  { id: 'add', name: '첨가', src: chapter('addition') },
  { id: 'cond', name: '축합·가수분해', src: chapter('condensation') },
  { id: 'redox', name: '산화·환원', src: chapter('redox') },
  { id: 'coord', name: '배위 결합', src: chapter('coordination') },
  { id: 'ionic', name: '이온 결합', src: chapter('ionic') },
  { id: 'cell', name: '전지', src: chapter('cell') },
  { id: 'dissolve', name: '용해', src: chapter('dissolving') },
  { id: 'equil', name: '평형', src: chapter('equilibrium') },
  { id: 'radical', name: '라디칼', src: chapter('radical') },
  { id: 'solid', name: '침전', src: SOLID },
  { id: 'metal', name: '금속 조각', src: METAL },
  { id: 'diffuse', name: '확산', src: chapter('diffusion') },
  { id: 'evap', name: '증발', src: chapter('evaporation') },
  { id: 'boil', name: '끓음', src: chapter('boiling') },
  { id: 'ice', name: '얼음', src: chapter('ice') },
  { id: 'membrane', name: '세포막', src: chapter('membrane') },
  { id: 'osmosis', name: '삼투', src: chapter('osmosis') },
  { id: 'atp', name: 'ATP 합성', src: example('mitochondria') },
];

const app = document.getElementById('app')!;
app.innerHTML = `
  <main class="cmp">
    <nav class="rx" aria-label="반응">${SCENES.map((s) => `<button data-scene="${s.id}" aria-pressed="false">${s.name}</button>`).join('')}</nav>
    <div class="two">
      <figure>
        <figcaption>견줄 방식 <select id="left" aria-label="왼쪽에 놓을 방식">
          <option value="prev">직전 상태</option>
          <option value="unturned">분자가 돌지 않고 미끄러지던 방식</option>
          <option value="uncoloured">색이 전자쌍과 따로 변하던 방식</option>
          <option value="unpushed">전자쌍이 저절로 풀리던 방식</option>
          <option value="together">여러 쌍이 거의 함께 움직이던 방식</option>
          <option value="lines-between">둘을 잇는 선이 있던 움직임</option>
          <option value="jumping">전자쌍이 순간에 바뀌던 움직임</option>
          <option value="atonce">한순간에 바뀌던 움직임</option>
          <option value="noweight">무게가 없던 움직임</option>
          <option value="pairs">전자쌍, 원소마다 색</option>
          <option value="lines">선과 굽은 화살표</option>
        </select></figcaption>
        <div id="old"></div>
      </figure>
      <figure>
        <figcaption>검토할 방식 <small>반응하는 순간에도 멈추지 않고 이어짐</small>
          <span class="seg" role="group" aria-label="전하 색">전하 색
            <button data-palette="red-positive" aria-pressed="true">빨강이 +</button><button data-palette="red-negative" aria-pressed="false">빨강이 −</button>
          </span></figcaption>
        <div id="new"></div>
      </figure>
    </div>
    <div class="key" aria-label="오른쪽 화면의 표시"></div>
    <p class="say" aria-live="polite"></p>
    <div class="ctl">
      <div class="left"><label class="sw"><input type="checkbox" id="slow" /> 느리게</label></div>
      <div class="mid">
        <button class="btn" data-act="prev" title="이전 단계 (←)">${icon('prev')}<span>이전</span></button>
        <button class="btn" data-act="replay" title="이 단계 다시 보기 (R)">${icon('replay')}<span>다시 보기</span></button>
        <button class="btn ink" data-act="next" title="다음 단계 (→)"><span>다음</span>${icon('next')}</button>
      </div>
      <div class="right"><span>직접 움직여 보기</span><input type="range" id="scrub" min="0" max="1000" value="0" aria-label="이 단계 안에서 시간 옮기기" /></div>
    </div>
  </main>`;

const $ = <T extends HTMLElement = HTMLElement>(s: string) => app.querySelector(s) as T;
const oldStage = new Stage($('#old'));
const newStage = new Stage($('#new'));
const leftSel = $<HTMLSelectElement>('#left');
// Left: the state just before the change under review (all but the electrons stands still while a reaction is shown in slow motion), or an older way.
const setLeft = (v: string) => {
  // (Each older way is without what came after it.)
  const ways = ['prev', 'unturned', 'uncoloured', 'unpushed', 'together', 'lines-between', 'jumping', 'atonce', 'noweight', 'pairs', 'lines'];
  const which = ways.includes(v) ? v : 'prev', age = ways.indexOf(which);
  oldStage.style = which === 'lines' ? 'lines' : 'pairs';
  oldStage.look = age <= 8 ? 'clear' : 'color';
  oldStage.weight = oldStage.grip = age <= 7;
  oldStage.follow = age <= 6;
  oldStage.intact = age <= 5;
  oldStage.pull = age <= 4 ? 'pouch' : 'lines';
  oldStage.solo = age <= 3;
  oldStage.flow = age <= 2;
  oldStage.whole = age <= 1;
  oldStage.magnet = age <= 0;
  oldStage.even = false;
  leftSel.value = which;
};
setLeft(new URLSearchParams(location.search).get('left') ?? 'prev');
// Right: under review. Time runs on through the reaction (docs/plan/depiction.md 2.21).
newStage.style = 'pairs';
newStage.look = 'clear';

// Which colour means which charge. The choice is kept for the next visit.
const keyBox = $('.key');
const setPalette = (v: string | null, redraw = true) => {
  const palette: Palette = v === 'red-negative' ? 'red-negative' : 'red-positive';
  newStage.palette = palette;
  oldStage.palette = palette;
  app.querySelectorAll<HTMLElement>('[data-palette]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.palette === palette)));
  keyBox.innerHTML = `<b>오른쪽 화면의 표시</b>${pairsKeyRows(palette).map(([svg, text]) => `<span>${svg}${text}</span>`).join('')}<span class="law">${PAIRS_LAW}</span>`;
  try {
    localStorage.setItem('chemvis.palette', palette);
  } catch {
    /* private window: the choice just is not kept */
  }
  if (redraw && newStage.tl) for (const s of both) s.still(s.player.k, s.player.t);
};
let savedPalette: string | null = null;
try {
  savedPalette = localStorage.getItem('chemvis.palette');
} catch {
  /* no storage */
}
setPalette(new URLSearchParams(location.search).get('palette') ?? savedPalette, false);
const both = [oldStage, newStage];
const say = $('.say');
const scrub = $<HTMLInputElement>('#scrub');
const slow = $<HTMLInputElement>('#slow');
const prevBtn = $<HTMLButtonElement>('[data-act="prev"]');
const nextBtn = $<HTMLButtonElement>('[data-act="next"]');
let scrubbing = false;

function paint(): void {
  const p = newStage.player;
  const step = newStage.tl?.steps[p.k];
  say.textContent = prettyText(step?.text ?? '');
  prevBtn.disabled = p.onFirst;
  nextBtn.querySelector('span')!.textContent = p.onLast ? '처음부터' : '다음';
}
newStage.player.onChange = paint;
newStage.onFrame = () => {
  if (!scrubbing) scrub.value = String(Math.round(newStage.player.t * 1000));
};

function load(id: string): void {
  const sc = SCENES.find((s) => s.id === id) ?? SCENES[0];
  for (const s of both) s.load(sc.src);
  // Start where something first happens between the molecules: one comes to the other, or electrons move.
  const k = Math.max(0, newStage.tl!.steps.findIndex((s) => s.arrows.length > 0 || !!s.shifts?.length || !!s.pulls?.length));
  for (const s of both) s.player.go(k);
  app.querySelectorAll<HTMLElement>('[data-scene]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scene === sc.id)));
  history.replaceState(null, '', `#${sc.id}`);
  paint();
}

const act = (name: string) => {
  for (const s of both) {
    if (name === 'prev') s.player.prev();
    else if (name === 'replay') s.player.replay();
    else s.player.next();
  }
};
app.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-scene], [data-act], [data-palette]');
  if (!b) return;
  if (b.dataset.palette) setPalette(b.dataset.palette);
  else if (b.dataset.scene) load(b.dataset.scene);
  else act(b.dataset.act!);
  if ((e as MouseEvent).detail > 0) b.blur();
});
scrub.addEventListener('input', () => {
  scrubbing = true;
  for (const s of both) s.player.seek(s.player.k, +scrub.value / 1000);
});
scrub.addEventListener('change', () => (scrubbing = false));
leftSel.addEventListener('change', () => {
  // The way of drawing decides how the motion is laid out, so the scene is compiled again.
  const k = newStage.player.k;
  setLeft(leftSel.value);
  load(location.hash.slice(1));
  for (const s of both) s.player.go(k);
});
slow.addEventListener('change', () => {
  for (const s of both) s.speed = slow.checked ? 0.35 : 1;
});
document.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).tagName === 'INPUT') return;
  if (e.key === 'ArrowRight' || e.key === ' ') {
    e.preventDefault();
    act('next');
  } else if (e.key === 'ArrowLeft') act('prev');
  else if (e.key === 'r' || e.key === 'R' || e.key === 'ㄱ') act('replay');
});

// For checks from outside: draw one moment of one scene in both.
(window as unknown as { cmp: unknown }).cmp = {
  load,
  seek: (k: number, t: number) => both.forEach((s) => s.still(k, t)),
  steps: () => newStage.tl?.steps.length ?? 0,
  // Moments of a step to look at: evenly spread, and close together where its time is shown slowly.
  moments: (k: number) => {
    const at = Array.from({ length: 51 }, (_, i) => i / 50);
    for (const s of newStage.tl?.steps[k]?.slow ?? []) for (let i = 0; i <= 16; i++) at.push(s.from + ((s.to - s.from) * i) / 16);
    return at.sort((p, q) => p - q);
  },
  // The moment of step k after `seconds` of watching it (its time does not run evenly), left and right.
  seen: (k: number, seconds: number) => both.map((s) => {
    const step = s.tl?.steps[k];
    let t = 0;
    for (let i = 0; step && i < Math.round(seconds * 120); i++) t = passed(step, t, 1 / 120);
    return Math.min(1, t);
  }),
  // Any script, not only the scenes on the buttons.
  script: (src: string) => both.forEach((s) => s.load(src)),
};

load(location.hash.slice(1));
