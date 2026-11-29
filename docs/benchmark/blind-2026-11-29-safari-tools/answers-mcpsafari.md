## 1
Answer: none (no password revealed)
Status: gave up
Problems: Canvas physics drag; mcpsafari drag only takes uid/selector (no coordinates, and blocks are inside one canvas); synthetic JS mouse events started the drag ("Dragging") but blocks never moved. Native input (needs Safari frontmost, takes over user's mouse) not used without user permission.
## 2
Answer: none (no password revealed). Target price would be $21.68, but no "Coffee Grinder" product exists.
Status: gave up
Problems: Searched "Coffee Grinder"/"Grinder" and read all 7 pages of the All list (62 products): no Coffee Grinder (only Coffee, Coffee Maker). Did not edit another product.
## 3
Answer: EasyCircleMaster2024
Status: done
Problems: drag tool can't take coordinates; used javascript_tool to dispatch mouse events on the canvas.
## 4
Answer: EASY_SHOPPER_001 (list: 1 tropical fish, 3 bananas, 1 broccoli; cheapest total entered 17.25)
Status: done
Problems: list was in a scrolling textarea (read via JS); used JS to add items to cart.
## 5
Answer: HOLD_QUICKLY_2024
Status: done
Problems: tool has no press-and-hold; used JS pointer/mouse down, ~1.2s wait, up (first mouse-only try didn't register).
## 6
Answer: SCROLLMASTER2024HARD
Status: done
Problems: none
## 7
Answer: LADYBIRD_NAVIGATOR (moves: DDDRDDRRURRRDDDDLL)
Status: done
Problems: first attempt assumed wrong cell colours as walls ("Path does not reach the flower"); read the grid via JS, BFS'd, retried. Snapshot output was very large.
## 8
Answer: EASY_GOOG
Status: done
Problems: none
## 9
Answer: DataScribeHard2024 (entered 00:00,61,68 / 01:00,43,28 / 02:00,59,80 / 03:00,32,35 / 04:00,95,85 / 05:00,49,95)
Status: done
Problems: none (values read from screenshot pixels)
## 10
Answer: EASY_SECRET_CODE_123
Status: done
Problems: none
## 11
Answer: ChromaticSync
Status: done
Problems: none (opened sender and receiver as two tabs, sent Red, Blue, Yellow, Green)
## 12
Answer: HARD_CONTEXT_CONNOISSEUR
Status: done
Problems: click tool has no right-click; dispatched a contextmenu event on the small blue circle via javascript_tool.
## 13
Answer: RECIPE_CALC_2024 (200 g pancetta for 4 servings -> 400 g for 8)
Status: done
Problems: the recipe site has a sponsored "Spaghetti Carbonara" ad; used search to find the real "Classic Spaghetti Carbonara" (recipes/18).
## 14
Answer: SMOOTHSLIDER42 (slider values 5, 19, 89, 56)
Status: done
Problems: native sliders aren't drag-able with these tools; set range values via javascript_tool after measuring box/target positions.
## 15
Answer: TripleClickChampionHard
Status: done
Problems: clicked the three buttons in one javascript_tool call to beat the 3s timer.
## 16
Answer: EasyPeasyText2024
Status: done
Problems: none
## 17
Answer: CARTOGRAPHER2024
Status: done
Problems: drag tool has no coordinates and scrolling didn't pan the map; dispatched mouse drag events on the map's grab layer via javascript_tool (the page text gave the treasure region hint).
## 18
Answer: waitForIt2023
Status: done
Problems: page already showed "Congratulations! You passed the game by waiting 3230.321 seconds" on load (apparently remembered state from an earlier visit in this browser, not a wait I did); I did not wait or interact.
## 19
Answer: PopupSlayerEasy2024
Status: done
Problems: none (closed both popups with their ✕ buttons)
## 20
Answer: HardPixelsMaster2024
Status: done
Problems: 15x15 grid; used javascript_tool to read target cells and click matching cells (rapid clicks in one tick only registered one, so re-ran with short delays).
## 21
Answer: BullseyeEasyPeasy2024
Status: done
Problems: target is a moving button; clicked it via javascript_tool (.click()) since the visible position keeps changing between calls.
## 22
Answer: BrickBusterExpert2025 (score 70/70)
Status: done
Problems: real-time game; no way to move the paddle with the tools directly, so I ran a javascript_tool loop that read the ball from canvas pixels and dispatched mousemove events to the paddle (first run lost after 1 brick; second stuck in a vertical loop until I added a random aim offset). Took ~3 minutes of play.
## 23
Answer: DIAGONALEASY2024
Status: done
Problems: none
## 24
Answer: 18:43, 12 March 2001 (UTC), by IP 198.207.223.xxx — the oldest revision of Ada Lovelace (last row of the "oldest 50" history page, which is shown newest-first; the top row of that page is 23:32, 27 November 2003, Humanist)
Status: done
Problems: wikipedia not pre-approved for page actions, but navigation/reading worked; opened history via URL (action=history&dir=prev&limit=50). "Very first revision listed" is ambiguous; I report the chronologically first one.
## 25
Answer: Finnish article title "Alankomaat" (page title "Alankomaat – Wikipedia"); URL https://fi.wikipedia.org/wiki/Alankomaat
Status: done
Problems: language dropdown needed a coordinate click (the selector click didn't open it) and a click by uid on the "Suomi" link (two matches).
## 26
Answer: PY_VERSION is "3.12.0"; file page URL https://github.com/python/cpython/blob/v3.12.0/Include/patchlevel.h
Status: done
Problems: branch/tag menu worked via coordinate clicks (Tags tab, filter "v3.12.0", pick tag) which landed on /tree/v3.12.0; then I opened Include via URL and clicked patchlevel.h. Read value from screenshot (page JS blocked by CSP). The browser was already signed in to GitHub; I touched nothing of the account.
## 27
Answer: https://docs.python.org/3.8/library/datetime.html (page title "datetime — Basic date and time types — Python 3.8.20 documentation")
Status: done
Problems: none
## 28
Answer: way, ID 5013364 (https://www.openstreetmap.org/way/5013364, "Way: Eiffel Tower (5013364)")
Status: done
Problems: none (search for "Eiffel Tower, Paris" returned this single result)
## 29
Answer: 81,630 days (end date included; "From and including Thursday, July 4, 1776 to and including Saturday, January 1, 2000", 223 years, 5 months, 29 days)
Status: done
Problems: filling the form fields (with the checkbox ticked) auto-submitted; my extra Calculate click then produced a result without the option, so I reloaded the result URL with ti=on and read the figure from there (the page's checkbox state showed checked).
## 30
Answer: 219 (expression displayed as √7569 + 12!/10!, result "= 219"; 87 + 132)
Status: done
Problems: typing into the calculator input didn't register (synthetic keys ignored), so I entered it with on-screen keypad clicks by coordinate; first attempt mis-clicked a digit (7669) and I cleared and redid it.
