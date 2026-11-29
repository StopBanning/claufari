# Browser benchmark: Claufari (Safari) and Claude in Chrome

The same model drives both browsers, with each one's own tools, on the same tasks. Every task
is on a public site and changes nothing anywhere: no sign-ins, posts, purchases or settings.
Forms are filled in but not sent, except on practice sites made for it.

Recorded per task and browser:
- **done**: the answer or end state was reached and checked;
- **calls**: tool calls, counting a batch as one;
- **time**: wall-clock seconds from the first call to the last;
- **read**: characters of tool output Claude had to read;
- **hiccups**: anything that went wrong or needed a workaround.

| # | Site | Task | Checked by |
|---|------|------|------------|
| 1 | en.wikipedia.org | Reykjavik's population, from its article's infobox | the number on the page |
| 2 | developer.mozilla.org | From the Array page, go to `Array.prototype.flat()` and get the default `depth` | 1 |
| 3 | news.ycombinator.com | Titles and points of the top 5 stories | the list |
| 4 | github.com | The latest release of microsoft/playwright, from its releases page | the version |
| 5 | books.toscrape.com | Page through to page 3 and list its first 3 book titles | the titles |
| 6 | quotes.toscrape.com/scroll | Scroll until the 15th quote loads; its author | the author |
| 7 | the-internet.herokuapp.com/dropdown | Choose "Option 2" | the selected value |
| 8 | the-internet.herokuapp.com/hovers | Hover the second avatar and read its caption | "name: user2" |
| 9 | the-internet.herokuapp.com/javascript_alerts | Click "Click for JS Confirm" and answer OK | "You clicked: Ok" |
| 10 | the-internet.herokuapp.com/dynamic_loading/2 | Start, wait for the text that appears | "Hello World!" |
| 11 | the-internet.herokuapp.com/key_presses | Press Tab in the field | "You entered: TAB" |
| 12 | the-internet.herokuapp.com/drag_and_drop | Drag A onto B | the boxes read B, A |
| 13 | the-internet.herokuapp.com/nested_frames | Read the text of the middle frame | "MIDDLE" |
| 14 | the-internet.herokuapp.com/shadowdom | Read the text inside the shadow root | the text |
| 15 | the-internet.herokuapp.com/upload | Upload a small text file | its name on the result page |
| 16 | httpbin.org/forms/post | Fill the pizza form (name, size Medium, two toppings, a time), not sent | the values in the form |
| 17 | demoqa.com/date-picker | Set the date to 06/15/2026 with the picker | the field's value |
| 18 | quilljs.com | Type two lines into the editor | the editor's text |
| 19 | news.ycombinator.com/item | On today's top story's comments page, the first comment's author | the name |
| 20 | the-internet.herokuapp.com/entry_ad | Close the ad that pops up, then read the page heading | the modal gone |
