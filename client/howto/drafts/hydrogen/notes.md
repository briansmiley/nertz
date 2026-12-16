- Reordered for a first-time phone player: goal and layout first, then work piles, middle + tray, stock/waste + stuck, calling Nertz, scoring, and a 3-line Small print section.
- Cut duplicate move-source lists, desktop-only wording ("Click"), tap-to-play (off by default in `client/prefs.ts`, contrary to `README.md`), and draw-in-flight cancellation.
- Kept edge cases (table-size face-down counts, held-card grace, jams/end-round votes) in Small print so first-time players are not stuck wondering why a round ended or why work piles differ at 2 players.
- Dropped `shots/middle.png` by adding existing piles to `shots/ace.png`; added `shots/finished.png` because placing a King locks all other moves until cleared to the tray.
- Kept `shots/nertz.png` and `shots/score-sheet.png` as already good enough; specified phone upright (`393x852`) reshoots for `layout.png`, `work-pile.png`, `ace.png`, and new `finished.png`.
- Unsure of: player cap (kept "2 to 10", matching `draft.md` and `shared/protocol.ts` `MAX_PLAYERS`, though `README.md` says "2 to 6"), and whether `finished.png` is worth its height vs keeping the page even shorter.
- Best 3 interactive one-move demos (each one move the reader makes themselves):
  1. `work-pile.png` — drag `7♥` from your nertz pile onto `8♠` on the fanned work pile: `?setup=4_n7H.1KS.28S9DTC.3QH.45C_`
  2. `ace.png` — drag `A♠` from your nertz pile onto open felt beside existing piles: `?setup=4_nAS.17D.29C.3KH.45S.m4H_m2C_m6D_m3S`
  3. `nertz.png` — play your last nertz card (`5♥` onto `4♥`), then press **NERTZ!**: `?setup=2_n5H-.m4H_`
