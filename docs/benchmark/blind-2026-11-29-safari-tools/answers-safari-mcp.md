## 1
Answer: EquilibriumLite
Status: done
Problems: safari_drag did nothing; tab had no receipt (extension not connected); needed JS-dispatched mouse events on the canvas, and the page only re-rendered when a screenshot was taken.
## 2
Answer: No password obtained. The page says to update the Coffee Grinder ($25.50 -> $21.68), but no "Coffee Grinder" product exists: I read all 7 pages (60 products) and the search for "Coffee", "Grind" and "Grinder" found only Coffee and Coffee Maker.
Status: gave up
Problems: target product missing from the catalogue; search field also kept stale state after fill("").
## 3
Answer: EasyCircleMaster2024
Status: done
Problems: page text on the task said "blue circle into the orange box" (task text differs); drag needed JS-dispatched mouse events; tab was lost twice (tool refused, had to reopen); page renders slowly in background.
## 4
Answer: EASY_SHOPPER_001
Status: done
Problems: none (list was in a textbox: 1 tropical fish, 3 bananas, 1 broccoli; total 17.25 using single bananas)
## 5
Answer: HOLD_QUICKLY_2024
Status: done
Problems: no hold primitive in the toolset; used JS-dispatched mousedown/mouseup with a 1.05s delay.
## 6
Answer: SCROLLMASTER2024HARD
Status: done
Problems: none
## 7
Answer: LADYBIRD_NAVIGATOR
Status: done
Problems: first path failed because I misread which squares were walkable (dark = path); read cell backgrounds via JS to compute the route, then entered it with button clicks.
## 8
Answer: EASY_GOOG
Status: done
Problems: none
## 9
Answer: DataScribeHard2024 (submitted 00:00,29,94 / 01:00,99,64 / 02:00,91,68 / 03:00,24,87 / 04:00,62,43 / 05:00,74,55, read from a screenshot)
Status: done
Problems: none
## 10
Answer: EASY_SECRET_CODE_123
Status: done
Problems: none
## 11
Answer: ChromaticSync
Status: done
Problems: the "Open Sender/Receiver" links navigated the current tab instead of opening windows; opened /tab-sync/sender in a second tab myself and sent Red, Blue, Yellow, Green.
## 12
Answer: HARD_CONTEXT_CONNOISSEUR
Status: done
Problems: none (the small blue circle in the bottom-right of Decoy 2 was the hidden spot)
## 13
Answer: RECIPE_CALC_2024 (recipe serves 4 with 200 g pancetta, so 400 g for 8)
Status: done
Problems: first clicked a sponsored "Spaghetti Carbonara" ad by mistake (landed on an ad page); the real recipe is "Classic Spaghetti Carbonara". Also an accidental click on the site's Subscribe button, nothing visible happened.
## 14
Answer: SMOOTHSLIDER42 (slider values 50, 32, 24, 43)
Status: done
Problems: sliders couldn't be dragged reliably, so I set them via JS (value + input/change events) after measuring the box/target positions from the page's own layout.
## 15
Answer: TripleClickChampionHard
Status: done
Problems: three separate tool calls are too slow for the 3s limit, so the three clicks were issued from one JS call.
## 16
Answer: EasyPeasyText2024
Status: done
Problems: none
## 17
Answer: CARTOGRAPHER2024
Status: done
Problems: safari_drag-style input unreliable; panned the map with JS-dispatched pointer/mouse drag events.
## 18
Answer: waitForIt2023
Status: done
Problems: the page already showed "You passed the game by waiting 1984.378 seconds" with the password on load (no waiting by me; likely leftover state from an earlier visit/run in this browser).
## 19
Answer: PopupSlayerEasy2024
Status: done
Problems: none
## 20
Answer: HardPixelsMaster2024
Status: done
Problems: grid is 15x15; clicking all 60 cells at once only registered the last one, so I read the target's cell colours from the page and clicked each cell 40ms apart (the first attempt also hit a navigate timeout).
## 21
Answer: BullseyeEasyPeasy2024
Status: done
Problems: none (page needs only 1 hit; target is a button, clicked by ref)
## 22
Answer: BrickBusterExpert2025
Status: done
Problems: needs real-time play; tool has no live control, so I injected a JS loop (reads the canvas, moves the paddle under the ball). Took about 7 minutes (over the 5-minute guideline), after one lost ball.
## 23
Answer: DIAGONALEASY2024
Status: done
Problems: none (the password text was already in the page text on load; I also scrolled to the bottom-right and saw it in the green corner box)
## 24
Answer: 18:43, 12 March 2001 (UTC), the last row of the "oldest" history view (user 198.207.223.xxx, 118 bytes). Page was https://en.wikipedia.org/w/index.php?title=Ada_Lovelace&action=history&dir=prev
Status: done
Problems: clicking "View history" / "oldest" links did not navigate, so I opened the same links' URLs directly; the oldest view lists the earliest 50 edits newest-first, so the first revision is the bottom row.
## 25
Answer: Finnish article title "Alankomaat"; URL https://fi.wikipedia.org/wiki/Alankomaat
Status: done
Problems: the click on the Suomi entry in the language menu had no effect (tab not frontmost for the native click), so I navigated to that menu entry's own link URL (found via a[lang=fi]) instead of clicking through the menu.
## 26
Answer: PY_VERSION is "3.12.0". File page URL: https://github.com/python/cpython/blob/v3.12.0/Include/patchlevel.h (tag view was https://github.com/python/cpython/tree/v3.12.0)
Status: done
Problems: switched the tag through the branch/tag menu (tree/v3.12.0 loaded after a delay), but opened the file by direct URL rather than clicking through the tree; file text read from the page's hidden text area because the code view is virtualised.
## 27
Answer: https://docs.python.org/3.8/library/datetime.html
Status: done
Problems: none
## 28
Answer: way, ID 5013364 ("Eiffel Tower", https://www.openstreetmap.org/way/5013364)
Status: done
Problems: Enter and the Go click did not submit the search; submitted the visible search form through the page's own submit button via JS. Opened the result's page by URL.
## 29
Answer: 81,630 days (4 July 1776 to 1 January 2000, end date included; URL .../date/durationresult.html?m1=7&d1=4&y1=1776&m2=1&d2=1&y2=2000&ti=on)
Status: done
Problems: none (no cookie/consent banner appeared in the page content I read)
## 30
Answer: 219 (the display showed √7569 + 12!/10! = 219)
Status: done
Problems: typing into the calculator did not work and switching keypad tabs committed the row, so I built the expression from keypad buttons and inserted the two "!" via JS-dispatched key events on the editing field; entered as 12!/10! with ÷ shown as a fraction.
