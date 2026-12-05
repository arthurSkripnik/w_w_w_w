# Run Plan v2

Нова версія Run Plan, окремий артефакт. Живий план (plan-app, v52) не чіпаємо.
Стек і порядок робіт: https://claude.ai/artifact/QABed8TjoVBSwpSwXFbtAU

## Збірка
```
npm install
npm run build      # tsc + vite → dist/index.html (один файл)
```
dist/index.html публікується як артефакт (capabilities: db, user, mcp «Claude Code Remote» [fire_trigger]).

## Структура
```
src/main.tsx            вхід: стилі + оболонка
src/app/routes.ts       список екранів (SCREENS), desktopOnly = нема в нижній панелі телефону
src/app/Shell.tsx       верхня панель / нижня на телефоні, вибір екрана
src/screens/            екрани (поки Home з перевіркою зв'язку + заглушки)
src/platform/claude.ts  єдине місце, що торкається window.claude (db, mcp)
src/data/schema.ts      схеми колекцій (Zod)
src/domain/             чисті формули з v52: зони, структура сесій, розбір пробіжки, точність, навантаження/форма, аеробна база
src/ui/                 базові елементи (index.tsx), chart() на Observable Plot (chart.ts), <Chart> (Chart.tsx)
src/store/              data.ts (сигнали колекцій), derived.ts (похідні), actions.ts (усі записи), sync.ts (синхронізація)
src/sync/               Intervals.icu → документи пробіжок (icu.ts, plan.ts), спільне для скрипта й тестів
tools/icu-sync.ts       скрипт синхронізації, його запускає хмарне завдання
src/styles/             @layer tokens → base → components → screens; tokens.css = 00-tokens.css з v52 без змін
```

## Кроки
1. Каркас (готово 2026-11-24) · 2. Модель даних (2026-11-24) · 3. store (2026-11-24)
4. стилі й базові елементи · 5. Головна · 6. Календар, картка дня, Профіль · 7. Лабораторія · 8. База тренувань · 9. Персональні плани

## Дані (крок 2)
Схеми всіх колекцій: `src/data/schema.ts` (Zod). Модель погоджена: https://claude.ai/artifact/29zpL4nqzukHra56R4C6k6

Разове перенесення з v52 (лише читає джерела, пише JSON по документу, кожен перевіряє схемою):
```
node tools/migrate.ts <plan-app/src/js> <plan-state.json> <coach dir> <out dir>
```
Дані користувача в репозиторій не потрапляють: `out dir` тримати поза ним. Запис у базу артефакта робить Claude (ArtifactData batch).

## Store (крок 3)
- `store/data.ts`: одна підписка `onSnapshot` на колекцію, документи перевіряються схемою, лежать у сигналах. Екрани базу не чіпають.
- `store/derived.ts`: дні плану з тренуванням, пробіжкою, розбором і точністю; зони від порогу на дату; форма (втома 7 днів / 6 тижнів); аеробна база.
- `store/actions.ts`: logDay, swapDays, setLevel, addInjury, updateInjury, setLayout, updateAthlete, addThreshold. Кожен запис проходить схему.
- `store/sync.ts`: застосовує результати синхронізації з `sync/<час>` і просить завдання запуститися (див. «Синхронізація з COROS»).
- Потік (stream) не зберігається: те, що з нього треба розбору (перші 40 хв довгої, дрейф, відрізки за потоком, час у зонах пульсу), пишеться в `runs.stream` при імпорті.

Звірка з живим v52 (ті самі дані → ті самі числа). Дані користувача поза репозиторієм:
```
node tools/v52-dump.cjs <plan-app/src/js> <state.json> 2026-11-24 v52.json
V2_DATA=<out dir migrate.ts> V52_JSON=v52.json V52_TODAY=2026-11-24 npm test
```

## Елементи й графіки (крок 4)
- `src/ui/index.tsx`: Grid (12 колонок, на телефоні 6), Card, Stat, Pill, Button, Segmented, Table, Field, Details, StatusLine, Empty. Вигляд у `styles/components.css`.
- `src/ui/chart.ts`: `chart(spec, width)` на Observable Plot, види: line (лінія в часі з точками, смугами зон, лінією «сьогодні», планом пунктиром), bars (тижні), spark, hbars (зони пульсу). Кольори лише з токенів, тож темна тема працює сама.
- Звичайний регістр у підписах; вердикти в пігулках замість КАПСУ й [OK].
- Сторінка-зразок: `#kit` (не в меню).

## Step 5: Головна

- `src/screens/Home.tsx`: headline sentence (days to the race, forecast against the goal), the widget grid, Strava sync.
- `src/widgets/`: one file per widget (`today`, `forecast`, `form`, `aerobic`, `weekkm`, `injuries`, `vo2max`, `sleep`, `week`), listed in `index.ts`. A widget is `{id, title, span 3|6|12, rows?, link?, C}`; the host draws the card frame and hides a widget that throws.
- `src/domain/home.ts`: the numbers ported from v52 (forecast, VDOT, sleep week, readiness, plan-week km, injuries now and 30-day strip); `src/store/home.ts` wraps them as signals.
- Order and visibility come from `layout/home` in the database; widgets missing there keep their default place.
- The step 3–4 check panels moved to the hidden `#kit` page.

## Step 6a: Календар і картка дня

- `src/screens/Calendar.tsx`: weeks by plan phase (grid) or day by day (list); `#calendar/<date>` opens the day card under its week (full screen on phones).
- `src/calendar/DayCell.tsx`: one day, shared with the Головна week; `DayCard.tsx`: numbers, «Легше / За планом / Довше», how to run, km splits, strength, race plan, 5 km test → threshold, move/swap/start/undo, «Фактично було», the fact (Strava, pace, HR, RPE); `Report.tsx`: the Strava report.
- `src/domain/types.ts` (session types), `src/domain/text.ts` (v52 texts, KPIs, splits, verdicts, findings, shape).
- New actions: `moveToRest`, `markStart`, `revertDay`, `setActual`, `setExclude`, `plannedLevel`; `pullDay` in `store/strava.ts`.

## Step 6b: Профіль

`src/screens/Profile.tsx`, numbers in `src/domain/profile.ts`, body areas in `src/domain/areas.ts`, styles in `src/styles/profile.css`.
Sections: 01 Тіло і сон (edit → `athlete/me`), 02 Що з цього виходить (VO2max, max HR, thresholds), 03 Поріг і ціль
(a new `thresholds/<today>` entry, source `manual`; earlier days keep their zones; the goal time is updated in `goals/<id>`),
04 Зони темпу, 05 Пульсові зони, 06 Історія порогу, 07 Травми (body map, heatmap 30 days / all, log, add a record),
08 Дані («Перерахувати звіти», «Завантажити історію», moved here from Головна). Sections open by link: `#profile/body|est|threshold|zones|hr|history|injuries|data`.
Not ported: manual pace zones; the «VO2max за фактом Strava» row (comes with the Лабораторія forecast).

## Step 7a: Лабораторія (аналітика)

Widgets are shared by every screen with a board (`src/widgets/Board.tsx`): a widget has a compact tile (`C`) and/or a
full card (`Full`), and `layout/<screen>` (`home`, `lab`) lists which widgets stand there, in order and at which size.
Without a saved layout a screen shows `DEFAULTS` from `src/widgets/index.ts`. The «···» menu on each card puts the
widget on the other screen or takes it off this one. Full cards: `src/widgets/full/` (forecast, form, vo2int, aerobic,
hrz, weeks, history); numbers in `src/domain/lab.ts`, signals in `src/store/lab.ts`. `#lab/<widget id>` scrolls to a card.
Parity: `V52_LAB=<dump with lab>` adds the forecast checks (`tools/v52-dump.cjs` now writes `lab`). Known differences:
06.11 (v52 counts an easy run without work as a threshold equivalent) and 13.11 (swapped day).

## Step 7b: Порівняння

- `#compare` screen (`src/screens/Compare.tsx`): kinds of runs (as v52: легкі = base + recovery, фартлек = fartlek + pyramid, …), a picker of two runs, a verdict in words, the trend of the key metric, a table of differences (better = accent, never red/green), both runs lap by lap along the distance (pace or HR), rep by rep.
- New: compare a run with the mean of its kind over the 6 weeks before it (`avgSide` in `src/domain/compare.ts`, at least 2 runs).
- `#compare/<date>` (day card button «Порівняти з такими ж пробіжками») opens that day against the previous run of the kind.
- Widget «Тренд однотипних» (`src/widgets/full/cmptrend.tsx`), on Лабораторія by default.
- Board: «Прибрати звідси» now keeps the widget in the layout as hidden, so widgets added to a screen's defaults in later versions appear once and a removed one stays removed.
- Tests: `tests/compare.test.ts`.

## Step 8: База тренувань

- `#library` (`src/screens/Library.tsx`, arithmetic in `src/domain/library.ts`), ported from v52 12-library.js, 13-strength.js, 14-theory.js:
  01–04 types of sessions as cards grouped by effort (легкі, помірні, важкі, старти): shape strip, pace zone, how to run at the plan's median level, load per minute, RPE, forecast equivalent, times and levels in the plan, next one; «Порівняти» opens Порівняння of that kind),
  02 the plan by weeks with phases (type, level, minutes, `*` changed day; a day opens in Календар),
  03 coefficients with today's numbers, 04 rules of the plan, 05 strength sessions with weights on the next session, 06 theory and the race plan.
- Not ported: the zones table (it lives in Профіль; a link points there).
- Tests: `tests/library.test.ts`.

## Step 8a: one workout card

- `src/calendar/WorkoutCard.tsx`: the session card in three sizes with one anatomy (effort mark + short name + level, name, shape strip at the level, numbers):
  S = calendar grid cell and the Головна week, M = calendar list row, L = the template card of База тренувань.
- `DayCell` now renders a `WorkoutCard`; planned days show the level («≈62 хв · Р5»).
- База тренувань: L cards with a level switch Р1–Р10 (levels in the plan underlined): shape, minutes and «Як бігти» rebuild for the chosen level.

## Step 8b: one component per thing

Rule: a thing that means the same everywhere is one component; screens pass size and state, never copy markup.

- `WorkoutCard` (S/M/L) is used by the calendar grid and list, the Головна week, Порівняння (M rows with the a/b/mean swatch via `pick`),
  the day card header and «Сьогодні» (L), and База тренувань (L). `TypeTag` is the one «■ ШФ · Р5» tag.
- `src/calendar/Week.tsx`: `Week` (seven `DayCell`s) and `WeekLine` (week number, hours, km bar, days) for the calendar, the Головна week
  and «Рівні по тижнях» (`plan` shows every day as planned).
- `src/ui`: `Choice` (looks `seg`, `chips`, `nums`; `Segmented` wraps it), `KV` (sizes `l`, `m`, `s`, `rows`, `text`) and `Delta`
  replace hand-made chips, level buttons, `<dl>` lists and difference bars on every screen.
- «Зразки» (`#kit`) card 12 shows each component in its sizes and states.
- Removed the old per-screen CSS (`cmp-row`, `cmp-chip`, `cmp-dl`, `lib-w`, `lib-kv`, `lib-rules`, `lib-card-kv`, `wc-lv`, `dc-kpis`, `today-kv`) and `weekRows`.

## Step 9c: replace a day from the Base

- Day card → «Змінити план» → «Замінити з Бази»: effort group chips (`Choice`), the Base sessions of that group as `WorkoutCard` M,
  each at the level closest to the day's planned minutes (`src/domain/replace.ts`, `levelFor`).
- Warnings from the plan rules before saving: two hard days in a row, a third hard day in the week, a hard day less than 4 days before the race.
- `replaceDay` writes the new workout and a `replace` change into the day's history; «Повернути як було» undoes it.
- Generator and saved personal plans (9a, 9b) are postponed.


## Step 10: the character in the Profile

- `src/domain/character.ts`: stats 1–99 over 28 days (speed from the 10 km forecast, endurance from weekly km and the longest run,
  strength from HR Z4–Z5 minutes and hills, economy from the aerobic base, discipline from plan days done and easy HR),
  class from the two strongest body stats, HP from the form %, XP from km since the plan began, the race as a boss, perks.
  Formulas carried over from v52; nothing is stored.
- Widgets: «Персонаж» (compact and full, `src/widgets/character.tsx`, animated figure in `Runner.tsx`), «Характеристики» and
  «Бос і перки» (full). Each stat links to the widget it comes from.
- New board `profile` on top of the Profile (`layout/profile`); the widget menu now offers every other screen.
- New ui primitive `Meter` (labelled 0–100 bar with an optional goal tick), shown in «Зразки».

## Step 11: the journal form, the popup after a run, manual entry

- `src/domain/journal.ts`: the coach chat's questions (feel, legs, RPE, pain, fuel, against the plan, sleep, note) as one set;
  `journalPatch` writes only answered fields (a chat entry is merged), `injuryFor` puts pain into the injury log (extends yesterday's entry).
- Journal schema: new optional `legs`, `fuel`, `fit`.
- `src/calendar/JournalForm.tsx`: one form for the popup, the day card («Записати, як пройшло», with manual pace and HR when there is no Strava run)
  and «Сьогодні». Shown in «Зразки».
- `src/app/JournalPopup.tsx` + `src/store/journal.ts`: opens by itself for the latest run of the last 3 days without a record;
  «Пізніше» puts it off for that day (browser storage).
- The run-journal skill writes the same fields.

## Step 12: phone polish

- `Col.wide` in `Table`: a secondary column hidden under 480 px (threshold history: «Зміна», «Звідки»; weeks: «COROS»), so tables fit a phone without scrolling.
- Phone rules for calendar cells apply to every week row (`.cal-wk`), not only the grid; cells clip long text.
- Checked: every screen at 390 px in light and dark, no page-wide horizontal scroll.

## Step 13: day card in a window

- `Modal` in `src/ui`: backdrop, Esc / backdrop click close, focus in and back, page scroll locked; full screen on a phone; `wide` for the day card. Shown in Kit.
- Calendar opens `#calendar/<date>` in a wide `Modal` over the plan instead of under its week; ← → and «Закрити» work as before.
- The journal popup uses the same `Modal`.

## Step 14: day window, accessibility (WCAG 2.1 AA)

- `Modal` renders into `body` via a portal and sets `inert` on `#app`: Tab and screen readers stay in the window. Focus returns to the cell of the day that was open last (`returnTo`, cells carry `data-date`).
- Day card: ← → keys step through days (not while a field or a choice has focus); the header with ← → «Закрити» stays on top while scrolling (sticky; the backdrop uses margin, not padding, so it sticks at the very top).
- Headings: the card name is `h2` in a window (`WorkoutCard hLevel`); empty table headers got hidden text (`.vh`).
- Touch screens (`pointer: coarse`): every choice is at least 44 px tall; summaries 44 px; text fields show a 2 px focus line.
- Checked with axe-core 4.10 on the open day (light/dark, 1280/390): 0 violations.

## Step 15: day window by phase

- `dayPhase(day, today)` in `src/domain/home.ts`: future / today / done / missed / race; `phaseTag` is the status pill by the date («план», «сьогодні», «виконано 92%», «пропущено», «гонка»).
- The day card is three groups in one order: «Результат» → «План» → «Дії». Ahead: plan open, «Змінити план» folded (open when the day was already changed). Today: «Записати, як пройшло» on top. Done: two columns on a wide screen, Strava report left; record, plan (folded) and actions right. Missed: «пропущено» and the record open. Race/start: the race plan first.
- `Hint` in `src/ui`: «?» with the explanation behind it; grey explanatory paragraphs in the day card moved there. `Details` takes `open`.
- Section titles inside the day card and the report are `h4` under the group `h3`.

## Лабораторія: «?» in the card head

- A widget can give `how` (a small component): the board draws a «?» (`Hint` from `src/ui`) after the title of the full card, and the explanation opens on a line of its own under the head. Compact tiles have no «?».
- The grey «how it is counted» notes under the charts (forecast, form, VO2max reps, aerobic base, HR zones, weeks, history, distances, Характеристики) moved there; «Прогноз 10 км» lost its «Як це пораховано» block for the same «?».
- `.hint-t` now always takes its own line (it sat beside a short head on wide screens), the measure stays ≈68ch.

## Синхронізація з COROS (з 05.12.2026, замість Strava)
COROS → Intervals.icu (офіційна синхронізація) → цей застосунок. Сторінка артефакта не може звертатися до intervals.icu
(CSP пускає лише сервіси артефакта), тому синхронізацію робить хмарне завдання проєкту «Run Plan: пробіжки з COROS
(Intervals.icu)» (10:07 і 22:07 за Мадридом):
1. читає з бази режим `syncreq/next` (`plan` | `redo` | `archive` | `day:YYYY-MM-DD`; кнопки на сторінці пишуть його і запускають завдання);
2. зберігає колекції в папку, запускає `npm run icu-sync -- --db <папка> --out <папка> --mode <режим>`;
3. пише кожен файл результату як новий документ `sync/<час>`; сторінка (`store/sync.ts`) застосовує записи і лишає 20 останніх рядків.

Логіка днів (`src/sync/plan.ts`) та сама, що була для Strava: найдовша пробіжка дня = сесія (кола з інтервалів Intervals.icu,
потужність з потоку, найкращі 5/10/21 км з потоку відстані, факти з потоку); інші того дня й поза планом = додатковий обсяг;
архів = лише підсумки. Копія тієї самої пробіжки зі Strava (той самий день, ±0,3 км) замінюється, «не враховувати» зберігається.
- Навантаження COROS в Intervals.icu немає: `corosLoad` оцінюється з посекундного пульсу (TRIMP, k = 3,5), `corosEst: true`.
  На 42 пробіжках вересня–листопада 2026 середня похибка 5,6.
- Погода: власна погода Intervals.icu, якщо акаунт її має (платна функція), інакше Open-Meteo в точці старту.
  Безкоштовний ліміт Open-Meteo спільний для хмарної адреси і буває вичерпаний; тоді погода порожня і сторінка бере кліматичну норму.
- Ключ: секрет середовища (Network secrets, host intervals.icu, заголовок Authorization: Basic). Для локальної перевірки `ICU_KEY=<ключ>`.
- Пробіжки до 30.03.2025 є лише в старих записах зі Strava.
