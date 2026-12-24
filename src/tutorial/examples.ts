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
step "이산화탄소(CO2)의 C는 조금 +를 띠어요. 물 분자의 비공유 전자쌍(−)이 이 C에 끌려서, 두 분자가 서로 다가가요"
  approach w.O c.C
step "물 분자의 O에 있던 전자쌍이 CO2의 C로 끌려가 새 O–C 결합이 돼요. 이 전자쌍이 C=O 이중 결합의 전자쌍 하나를 밀어내고, 밀려난 전자쌍은 O로 옮겨 가요"
  arrow w.O:lp -> w.O~c.C
  arrow c.C~c.O1 -> c.O1
step "물 분자와 이산화탄소가 막 이어진 분자예요. 한쪽 O에 붙은 H+가 −를 띤 옆 O로 끌려가면 탄산(H2CO3)이 돼요"
  transfer w.H1 to c.O1
step "빗물에는 이산화탄소가 녹아서 생긴 탄산(H2CO3)이 들어 있어요. 빗물이 땅속으로 스며들면, 탄산이 석회암(탄산칼슘, CaCO3) 표면에 끌려 다가가요"
  approach w.H2 s4.O1
step "탄산(H2CO3)의 H+가 석회암 표면에 있는 탄산 이온(CO32-)의 O로 끌려가요. H+를 잃은 탄산은 탄산수소 이온(HCO3-)이 돼요"
  transfer w.H2 to s4.O1
step "석회암 표면의 탄산 이온(CO32-)이 H+를 얻으면 탄산수소 이온(HCO3-)이 되어, 옆의 칼슘 이온(Ca2+)과 서로 당기는 힘이 약해져요. 그래서 두 이온은 물 분자에 둘러싸인 채 물속으로 녹아 나가요"
  dissolve s3 s4 from s
step "석회암에서 녹아 나온 칼슘 이온(Ca2+)과 탄산수소 이온(HCO3-)은 지하수를 따라 흘러가요. 오랜 시간 석회암이 조금씩 녹아 나간 자리가 동굴이에요. 녹아 있던 이온이 다시 결정이 되는 과정은 예시 '종유석과 석순이 자랄 때'에서 볼 수 있어요"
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
step "석순 위에 고인 물속에서 탄산수소 이온(HCO3-) 두 개가 만나요. 한쪽의 H는 조금 +, 다른 쪽의 O는 −를 띠어서 서로 끌려 다가가요"
  approach b1.H1 b2.O3
step "한쪽 탄산수소 이온(HCO3-)의 H+가 다른 쪽 탄산수소 이온의 O로 옮겨 가요. H+를 잃은 쪽은 탄산 이온(CO32-)이 되고, H+를 얻은 쪽은 탄산(H2CO3)이 돼요"
  transfer b1.H1 to b2.O3
step "탄산(H2CO3) 안에서는 H+ 하나가 옆 O로 옮겨 가기도 해요. 이렇게 H가 둘 붙은 O는 물 분자가 되어 떨어져 나가기 쉬워요"
  transfer b2.H1 to b2.O3
step "탄산(H2CO3)이 물과 이산화탄소(CO2)로 나뉘어요. −를 띤 O의 비공유 전자쌍이 C로 끌려가 C=O 결합이 하나 더 생기면, H가 둘 붙은 O와 C를 잇던 전자쌍이 그 O로 밀려나면서 물 분자가 떨어져 나가요"
  arrow b2.O1:lp -> b2.O1~b2.C
  arrow b2.C~b2.O3 -> b2.O3
step "동굴 공기에는 이산화탄소(CO2)가 적어요. 그래서 물방울 속에서 생긴 CO2는 공기로 빠져나가요"
  gas-out CO2
step "물방울 속의 칼슘 이온(Ca2+)과 탄산 이온(CO32-)이 서로 끌려 석순 표면에 붙어요. 이렇게 탄산칼슘(CaCO3) 결정이 자라요"
  precipitate Ca2+ CO32- onto s
step "물방울이 떨어질 때마다 물에 녹아 있던 탄산칼슘이 결정이 되어 쌓이면서 석순은 위로 자라요. 천장에 매달린 물방울에서도 탄산칼슘이 결정이 되어, 종유석은 아래로 자라요"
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

step "다 방전된 리튬 이온 전지예요. 리튬은 모두 양극(금속 산화물)의 층 사이에 이온(Li+) 상태로 있어요"
  note cathode "층 사이에 리튬 이온이 있는 산화물"
step "전지를 충전하면 충전기가 양극(금속 산화물)의 전자를 음극(흑연)으로 보내요. 전자(−)가 간 만큼 리튬 이온(Li+)도 전해질(이온이 지나다니는 액체)을 지나 흑연 층 사이로 끌려 들어가요"
  charge 4
step "전지를 처음 충전할 때는 흑연 표면에서 전해질(이온이 지나다니는 액체) 일부가 전자를 얻어 분해돼요. 분해된 전해질은 리튬과 함께 얇은 막(SEI)이 되는데, 이 막에 갇힌 리튬은 다시 나오지 못해요"
  sei 1
step "전지를 쓰면(방전) 흑연 속 리튬의 전자가 기기를 거쳐 양극(금속 산화물)으로 흘러가요. 전자를 잃은 리튬 이온(Li+)도 전해질(이온이 지나다니는 액체)을 지나 양극으로 끌려가요"
  discharge 4
step "흑연 표면에는 전해질이 분해되어 생긴 얇은 막(SEI)이 있어요. 이 막은 충전할 때마다 조금씩 두꺼워지고, 그때마다 리튬이 더 갇혀요"
  charge 3
  sei 1
step "전지를 쓰면(방전) 흑연 속 리튬은 양극(금속 산화물)으로 돌아가지만, 흑연 표면의 얇은 막(SEI)에 갇힌 리튬은 돌아가지 못해요. 갇힌 리튬이 늘수록 전지에 저장할 수 있는 전기의 양(용량)이 줄어요. 오래 쓴 전지가 빨리 닳는 주된 까닭이 이것이에요"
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

step "ATP는 세포가 일할 때 쓰는 분자예요. ADP라는 분자에 인산을 하나 이으면 ATP가 돼요. 그런데 ADP와 인산은 둘 다 −를 띠어서, 가까워지면 서로 밀어내요"
  repel d.O7 p.P
  note d "ADP"
  note p "인산"
step "ADP와 인산은 세포가 일할 때 쓰는 분자인 ATP의 재료예요. 둘 다 −를 띠어서 저절로는 이어지지 않는데, 둘을 이어 ATP로 만드는 단백질이 ATP 합성 효소예요. 이 효소의 주머니에는 +인 곳이 있어서, ADP와 인산이 그 안으로 끌려 들어와요"
  bind p.P d.O7 to a
  note d "ADP"
  note p "인산"
  note a "ATP 합성 효소"
step "음식이 몸속에서 분해되면 전자(−)가 나와요. 세포 속 미토콘드리아의 막에서는 이 전자가 막 아래쪽의 산소로 끌려가는데, 곧장 가는 길이 막혀 있어서 막 위쪽으로 돌아가요. 이때 아래쪽에 있던 수소 이온(H+)도 전자에 끌려 함께 올라가요. 산소로 내려가는 길은 전자만 지나갈 수 있어서, H+는 막 위쪽에 남아요"
  pump e 2 H+ out by e-
  note e.O1 "산소"
  note e.e- "음식에서 온 전자"
step "음식에서 나온 전자는 막에 박힌 전자 전달계(전자가 지나가는 단백질)를 거쳐 산소로 끌려가요. 전자가 지나갈 때마다 수소 이온(H+)이 전자에 끌려 올라가 막 위쪽에 남아요. 그래서 위쪽에는 +인 H+가 쌓이고, 아래쪽에는 전자를 얻어 −가 된 산소가 늘어나요"
  pump e 4 H+ out by e-
  note e "전자 전달계"
step "막 위쪽에 쌓인 수소 이온(H+)은 막 아래쪽에 있는 −인 산소에 끌려요. 그런데 막을 지나 내려가는 길은 ATP 합성 효소의 바퀴뿐이에요. H+가 하나 내려갈 때마다 바퀴가 한 칸씩 돌고, 바퀴에 달린 굽은 축도 함께 돌면서 인산을 ADP 쪽으로 밀어요. 내려온 H+ 두 개가 산소 하나와 만나면 물이 돼요"
  cross 3 H+ via a
  note d "ADP"
  note p "인산"
step "ATP 합성 효소 안에서 굽은 축이 인산을 ADP에 바짝 밀어붙여요. 인산과 ADP가 서로 밀어내는 힘을 이길 만큼 가까워지면, 둘이 이어져 ATP가 되고 물 분자 하나가 빠져나와요"
  condensation p.P d.O7
  note d.P2 "ADP"
  note p.P "인산"
step "수소 이온(H+)이 효소의 바퀴를 지나 더 내려오면, 바퀴에 달린 굽은 축이 더 돌아서 ATP가 든 주머니를 누르지 않게 돼요. 주머니가 헐거워지면 그 안에 있던 ATP가 빠져나와요"
  cross 3 H+ via a
step "ATP 안에는 −를 띠어 서로 밀어내는 인산들이 이어져 있어요. 물 분자가 그 사이를 끊으면 인산 하나가 튕겨 나가요. 세포의 단백질은 ATP를 이렇게 끊으면서 모양이 바뀌고, 그래서 근육이 움직이고 물질이 옮겨져요"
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

step "흙 속 점토 알갱이 표면에는 −를 띤 부위가 있어서, 칼륨 이온(K+)과 칼슘 이온(Ca2+)이 여기에 끌려 붙어 있어요(흡착). 점토에 붙어 있는 이온은 뿌리가 흡수할 수 없어요"
  note c "흡착된 K+"
  note p "H+ 펌프"
  note k "K+ 통로"
step "뿌리털 세포의 막에는 ATP(세포가 일할 때 쓰는 분자)를 써서 수소 이온(H+)을 흙 속 물로 내보내는 펌프 단백질이 있어요. +인 H+가 나간 만큼 세포 안쪽에는 −가 남아요"
  pump p 2 H+ out
step "뿌리털에서 나온 수소 이온(H+)이 점토 표면의 − 부위로 끌려가 자리를 차지하면, 거기에 붙어 있던 칼륨 이온(K+)이 흙 속 물로 밀려 나와요(이온 교환)"
  exchange c with H+ on clay
step "뿌리털 세포가 H+를 내보내고 나면 세포 안쪽에 −가 남아요. 흙 속 물에 있는 칼륨 이온(K+)은 이 −에 끌려, 막에 있는 K+ 통로를 지나 세포 안으로 들어가요"
  cross c via k
`),
  },
];
