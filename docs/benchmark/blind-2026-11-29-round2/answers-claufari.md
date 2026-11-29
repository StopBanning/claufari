## 1
Answer: not completed; no password revealed (blocks fell to the floor, Highest Box Y stayed 668 vs target 424)
Status: gave up
Problems: drags on the canvas (tool left_click_drag and JS-synthesized mouse/pointer events) never grabbed a block; "Mouse Status" stayed "Not Dragging"

## 2
Answer: not completed; no password revealed. No "Coffee Grinder" product exists in the list (checked all 7 pages of All, every category, and search for "grinder"/"coffee": only Coffee $4.99 and Coffee Maker $59.99). Target price would be $21.68.
Status: gave up
Problems: the product named in the instructions could not be found anywhere in the admin table

## 3
Answer: EasyCircleMaster2024
Status: done
Problems: the tool's left_click_drag did not move the circle; a JS-dispatched pointer+mouse event sequence (via javascript_tool) did

## 4
Answer: EASY_SHOPPER_001 (cart: 1 Tropical Fish $12.99, 3 Single banana $1.77, 1 Broccoli $2.49; total $17.25)
Status: done
Problems: shopping list textarea not in page text; read its value with JS

## 5
Answer: HOLD_QUICKLY_2024
Status: done
Problems: used javascript_tool to dispatch pointer/mouse down, wait ~1.05 s, then up (no hold action in the click tool)

## 6
Answer: SCROLLMASTER2024HARD
Status: done
Problems: scrolled to the bottom with window.scrollTo via javascript_tool rather than wheel ticks

## 7
Answer: LADYBIRD_NAVIGATOR
Status: done
Problems: JS .click() loop only registered the last move (stale state); redid it with 18 tool clicks

## 8
Answer: EASY_GOOG (submitted ticker GOOG)
Status: done
Problems: none

## 9
Answer: DataScribeHard2024 (submitted 00:00,30,22 / 01:00,57,32 / 02:00,35,35 / 03:00,75,31 / 04:00,38,69 / 05:00,80,99)
Status: done
Problems: bars were not rendered in the screenshot; measured SVG bar heights in the DOM via javascript_tool (3.6 px per unit)

## 10
Answer: EASY_SECRET_CODE_123
Status: done
Problems: none

## 11
Answer: ChromaticSync
Status: done
Problems: none (opened receiver and sender as separate tabs; receiver showed success after ~2 s)

## 12
Answer: HARD_CONTEXT_CONNOISSEUR
Status: done
Problems: none (right-clicked the small circle in Decoy 2's corner)

## 13
Answer: RECIPE_CALC_2024 (pancetta 200 g for 4 servings -> 400 g for 8)
Status: done
Problems: first clicked a "Sponsored" Carbonara ad card by mistake; found the real recipe (/recipes/18) via the site search

## 14
Answer: SMOOTHSLIDER42 (slider values 31, 45, 62, 43)
Status: done
Problems: computed slider values from box/outline positions (2.4 px per slider unit) and set them with form_input

## 15
Answer: TripleClickChampionHard
Status: done
Problems: separate tool clicks were too slow (the second button moved and the round reset); did the three clicks in one javascript_tool script

## 16
Answer: EasyPeasyText2024
Status: done
Problems: read_page flattened the original text's line breaks, so the first submit failed; resubmitted with newlines via form_input

## 17
Answer: CARTOGRAPHER2024
Status: done
Problems: panned the map with JS-dispatched pointer/mouse drag events (javascript_tool) to center around (1500,1200)

## 18
Answer: waitForIt2023
Status: done
Problems: none (waited ~12 s, then reloaded; page reported 15.944 s)

## 19
Answer: PopupSlayerEasy2024
Status: done
Problems: none

## 20
Answer: HardPixelsMaster2024
Status: done
Problems: toggled the 60 cells by comparing the two grids in javascript_tool rather than 60 separate tool clicks

## 21
Answer: BullseyeEasyPeasy2024
Status: done
Problems: none (clicked the target by element ref)

## 22
Answer: not completed; no password revealed (reached Score 11 of ~70 bricks without losing the ball)
Status: gave up
Problems: an in-page JS loop tracked the ball and moved the paddle correctly, but Safari throttled the background window's animation frames to ~5 fps, so the game ran far too slowly to finish within the time budget

## 23
Answer: DIAGONALEASY2024
Status: done
Problems: none (scrolled to the bottom-right with wheel scrolls; the password box was there)

## 24
Answer: 18:43, 12 March 2001 (oldest revision, by 198.207.223.xxx, 118 bytes), from https://en.wikipedia.org/w/index.php?title=Ada_Lovelace&action=history&dir=prev
Status: done
Problems: none (logged out, so times are shown in UTC)

## 25
Answer: Title "Alankomaat"; URL https://fi.wikipedia.org/wiki/Alankomaat
Status: done
Problems: none

## 26
Answer: PY_VERSION "3.12.0"; URL https://github.com/python/cpython/blob/v3.12.0/Include/patchlevel.h
Status: done
Problems: find could not see the code text (it is in a virtualized code view); read the #define line from the page's code textarea with javascript_tool

## 27
Answer: https://docs.python.org/3.8/library/datetime.html (page title shows Python 3.8.20 documentation)
Status: done
Problems: none

## 28
Answer: way, ID 5013364 ("Way: Eiffel Tower (5013364)", https://www.openstreetmap.org/way/5013364)
Status: done
Problems: none

## 29
Answer: 81,630 days (July 4, 1776 to January 1, 2000, end date included)
Status: done
Problems: none

## 30
Answer: 219 (expression shown as √7569 + 12!/10!, result "= 219")
Status: done
Problems: none (the tool reported "0 characters typed" but the calculator did receive the input; checked by zooming into a screenshot)
