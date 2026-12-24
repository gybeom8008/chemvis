/**
 * Ready-made scenes on particular topics, like the sample notes a notes app
 * ships with. They open in the workspace, where they can be played and edited.
 * Each one strings together several basic changes from the tutorial.
 */
export interface Example {
  id: string;
  title: string;
  /** One line under the title in the list. */
  summary: string;
  script: string;
}

const s = (x: string) => x.replace(/^\n/, '');

export const EXAMPLES: Example[] = [
  {
    id: 'limestone',
    title: '석회 동굴이 생길 때',
    summary: '이산화탄소가 녹은 빗물은 약한 산이 되어 석회암을 조금씩 녹여요',
    script: s(`
scene "석회암이 녹아 동굴이 생길 때"
stage interface
lens attract off
crowd H2O in water 18
mol c = CO2 at 330,120
mol w = H2O at 300,330
crystal s = CaCO3 at water 6x1

step "비가 내릴 때 공기 중의 이산화탄소(CO2)가 빗물에 녹아들어요"
  gas-in c
step "물 분자가 CO2의 C에 다가가요. 이때 O의 비공유 전자쌍은 C를 향해 있어요"
  approach w.O c.C
step "O의 전자쌍은 새 O–C 결합이 되고, C=O 결합 하나의 전자쌍은 O로 옮겨 가요"
  arrow w.O:lp -> w.O~c.C
  arrow c.C~c.O1 -> c.O1
step "이어서 H+ 하나가 옆 O로 옮겨 가면 탄산(H2CO3)이 돼요"
  transfer w.H1 to c.O1
step "빗물에 녹은 탄산은 땅속 석회암(탄산칼슘, CaCO3) 표면에 다가가요"
  approach w.H2 s4.O1
step "탄산의 H+가 석회암 표면에 있는 탄산 이온(CO32-)의 O로 옮겨 가요. 탄산은 H+를 내주고 탄산수소 이온(HCO3-)이 돼요"
  transfer w.H2 to s4.O1
step "H+를 얻은 탄산 이온도 탄산수소 이온이 돼요. 이 이온과 옆의 칼슘 이온(Ca2+)은 물 분자에 둘러싸인 채 물속으로 녹아 나가요"
  dissolve s3 s4 from s
step "석회암은 이렇게 조금씩 녹아서 동굴이 돼요. 녹아 나간 칼슘 이온과 탄산수소 이온은 지하수를 따라 흘러가요. 이 이온들이 다시 결정이 되는 과정은 예시 '종유석과 석순이 자랄 때'에서 볼 수 있어요"
  note s3 "칼슘 이온"
  note s4 "탄산수소 이온"
  note c "탄산수소 이온"
`),
  },
  {
    id: 'stalactite',
    title: '종유석과 석순이 자랄 때',
    summary: '동굴 물방울에서 이산화탄소가 빠져나가면, 녹아 있던 탄산칼슘이 다시 결정이 돼요',
    script: s(`
scene "종유석과 석순이 자랄 때"
stage interface
lens attract off
crowd H2O in water 14
crystal s = CaCO3 at water 6x1
mol b1 = HCO3- at 300,400
mol b2 = HCO3- at 560,310
mol ca = Ca2+ at 790,370

step "동굴 천장에서 떨어진 물방울이 바닥의 석순 위에 고여 있어요. 이 물에는 석회암에서 녹아 나온 칼슘 이온(Ca2+)과 탄산수소 이온(HCO3-)이 들어 있어요"
  note ca "칼슘 이온"
  note b1 "탄산수소 이온"
  note b2 "탄산수소 이온"
step "탄산수소 이온 하나가 다른 탄산수소 이온에 다가가요. 이때 한쪽의 H는 다른 쪽의 O를 향해 있어요"
  approach b1.H1 b2.O3
step "한쪽 이온의 H+가 다른 쪽 이온의 O로 옮겨 가요. 그러면 H+를 내준 쪽은 탄산 이온(CO32-)이 되고, H+를 얻은 쪽은 탄산(H2CO3)이 돼요"
  transfer b1.H1 to b2.O3
step "탄산 안에서도 H+ 하나가 옆 O로 옮겨 가요"
  transfer b2.H1 to b2.O3
step "C–O 결합의 전자쌍은 O로 옮겨 가서 물 분자가 떨어져 나가요. 남은 O의 비공유 전자쌍은 C=O 결합이 되어 CO2가 생겨요"
  arrow b2.O1:lp -> b2.O1~b2.C
  arrow b2.C~b2.O3 -> b2.O3
step "동굴 공기에는 CO2가 적어서, 생긴 CO2는 물방울 밖 공기로 빠져나가요"
  gas-out CO2
step "남은 칼슘 이온과 탄산 이온은 석순 표면에서 다시 탄산칼슘 결정이 돼요"
  precipitate Ca2+ CO32- onto s
step "이 반응이 물방울마다 되풀이되면서 석순은 위로 자라요. 천장에 매달린 물방울에서도 같은 반응이 일어나서, 종유석은 아래로 자라요"
  wait
`),
  },
  {
    id: 'li-battery',
    title: '리튬 이온 전지: 충전·방전과 수명',
    summary: '충전과 방전 때 리튬 이온이 두 전극 사이를 오가고, SEI 막에 리튬이 갇힐수록 용량이 줄어요',
    script: s(`
scene "리튬 이온 전지가 충전과 방전을 되풀이하며 닳을 때"
stage battery
load cathode 10
crowd EC in electrolyte 5

step "다 방전된 전지예요. 리튬은 모두 양극(금속 산화물)의 층 사이에 이온(Li+) 상태로 있어요"
  note cathode "층 사이에 리튬 이온이 있는 산화물"
step "충전하면 충전기가 양극에서 전자를 빼내 음극으로 보내요. 그만큼 Li+가 전해질과 분리막을 지나 흑연 층 사이로 들어가요"
  charge 4
step "처음 충전할 때는 흑연 표면에서 전해질 일부가 전자를 얻어 분해돼요. 분해된 전해질은 리튬과 함께 얇은 막(SEI)이 되는데, 여기 갇힌 리튬은 다시 나오지 못해요"
  sei 1
step "방전하면 흑연 속 리튬이 전자를 내보내요. 전자는 기기를 거쳐 양극으로 가고, Li+도 전해질을 지나 양극으로 가요"
  discharge 4
step "SEI는 충전할 때마다 조금씩 두꺼워지고, 그때마다 리튬이 더 갇혀요"
  charge 3
  sei 1
step "쓸 수 있는 리튬이 줄어든 만큼, 전지에 저장할 수 있는 전기의 양(용량)도 줄어요. 오래 쓴 전지의 수명이 짧아지는 주된 까닭이 이것이에요"
  discharge 3
`),
  },
  {
    id: 'mitochondria',
    title: '미토콘드리아의 ATP 합성',
    summary: '서로 밀어내는 ADP와 인산을, H⁺가 돌리는 효소가 밀어붙여 ATP로 만들어요',
    script: s(`
scene "미토콘드리아가 ATP를 만들 때"
stage mito
protein e = pump at 124
protein a = synthase at 520
crowd H2O in outside 8
crowd H2O in inside 12
place H+ at 44,382 x2
place H+ at 44,420 x2
place H+ at 44,458 x2
place H+ at 720,60
mol p = H2PO4- at 400,548
mol d = ADP at 780,548

step "ATP는 세포가 근육을 움직이거나 물질을 나를 때 쓰는 분자예요. ADP에 인산을 하나 더 이으면 ATP가 돼요. 그런데 ADP와 인산은 둘 다 −를 띠어서, 가까워지면 서로 밀어내요"
  repel d.O7 p.P
  note d "ADP"
  note p "인산"
step "그래서 ATP 합성 효소라는 단백질이 둘을 밀어붙여서 이어요. 먼저 ADP와 인산이 효소의 주머니에 있는 +에 끌려 들어와요. 아직은 서로 떨어져 있어요"
  bind p.P d.O7 to a
  note a "ATP 합성 효소"
step "미는 힘은 수소 이온(H+)에서 나와요. 산소는 전자를 아주 세게 끌어당겨요. 음식에서 온 전자 두 개가 막 위쪽을 돌아 산소까지 끌려가고, +인 H+는 전자에 붙어 함께 올라가요. 그런데 위에서 산소로 내려가는 길은 전자만 지나갈 수 있어요. 그래서 H+는 위에 남아요"
  pump e 2 H+ out by e-
  note e.O1 "산소"
  note e.e- "음식에서 온 전자"
step "전자가 산소로 갈 때마다 같은 일이 되풀이돼요. 위에는 +인 H+가 쌓이고, 아래에는 전자를 받아 −가 된 산소가 늘어나요"
  pump e 4 H+ out by e-
  note e "전자 전달계"
step "위의 H+는 아래의 −에 끌리지만, 내려갈 길은 효소의 바퀴뿐이에요. H+가 하나 내려갈 때마다 바퀴가 한 칸씩 돌고, 바퀴에 달린 굽은 축도 함께 돌면서 인산을 ADP 쪽으로 밀어요. 내려온 H+는 −인 산소와 만나 물이 돼요"
  cross 3 H+ via a
step "바짝 눌린 ADP와 인산이 이어져 ATP가 되고, 물 분자 하나가 빠져나와요"
  condensation p.P d.O7
step "H+가 더 내려오면 축이 더 돌아서 비켜나요. 그러면 주머니가 헐거워져서, 붙잡혀 있던 ATP가 빠져나와요"
  cross 3 H+ via a
step "ATP 안에는 서로 밀어내는 인산들이 이어져 있어요. 물이 그 사이를 끊으면 인산이 튕겨 나가요. 세포의 단백질은 ATP를 이렇게 끊으면서 모양이 바뀌고, 그래서 근육이 움직이고 물질이 옮겨져요"
  hydrolysis p.P~d.O7
`),
  },
  {
    id: 'root',
    title: '뿌리털이 양분을 얻을 때',
    summary: '뿌리가 내보낸 H⁺가 점토에 흡착된 K⁺와 바뀌면, 떨어져 나온 K⁺가 뿌리털 세포로 들어가요',
    script: s(`
scene "뿌리털이 흙에서 칼륨 이온을 얻을 때"
stage root
protein p = pump at 260
protein k = channel K+ at 700
crowd H2O in outside 10
crowd H2O in inside 12
mol c = K+ on clay
mol d = Ca2+ on clay
place H+ in inside x3

step "점토 알갱이 표면의 음전하 부위에 K+와 Ca2+가 흡착해 있어요. 이 상태로는 뿌리가 흡수할 수 없어요"
  note c "흡착된 K+"
  note p "H+ 펌프"
  note k "K+ 통로"
step "뿌리털 세포는 ATP 에너지를 써서 H+를 흙 속 물로 내보내요. +를 띤 H+가 나간 만큼 세포 안쪽에는 −가 남아요"
  pump p 2 H+ out
step "이 H+가 점토 표면에서 K+가 있던 부위를 차지하고, 떨어져 나온 K+는 흙 속 물로 나와요(이온 교환)"
  exchange c with H+ on clay
step "흙 속 물로 나온 K+는 세포 안에 남은 −에 끌려, K+ 통로를 지나 뿌리털 세포 안으로 들어가요"
  cross c via k
`),
  },
];
