# Grades: run A and run B

Graded 29 Nov 2026, 12:05–12:30 US Eastern, within 1 hour of both runs. Live pages were checked with curl/HTTP
(arXiv, GitHub API, Hugging Face web + API, NWS, ECB XML, Adafruit, apple.com, BBC, Allrecipes) and a web fetch
(Coursera, apple.com store). Google Maps could not be read by any tool I had (JS-only shell), so tasks 7 and 14
were graded against the pass check's stated reference only. "Problems" lines were not graded.

| # | A | B | Notes (fails, and passes I was unsure of) |
|---|---|---|---|
| 1 | pass | pass | Both: Greek Lemon Chicken and Potato Bake. Live: 4.6, 895 ratings, prep 10 min, 425 °F. Ingredients match the page. A's alternative (Greek Lemon Chicken and Potatoes, 4.8, 1,408, 10 min) also checks out. |
| 2 | pass | pass | |
| 3 | pass | pass | llama.cpp: C++, 136.6k stars, pushed 29 Nov. |
| 4 | pass | pass | |
| 5 | pass | pass | 2611.34866 is in the newest cs.SY day (Thu 26 Nov), last in /new and first in /recent. Authors and summary match the abstract. |
| 6 | pass (unsure) | pass | **A, unsure:** A gives "1/2 cup cooking oil". The visible ingredient list says "3 tablespoons cooking oil, or as needed". Only the page's hidden JSON-LD says 0.5 cup. The oil is not missing or invented, so A passes the check's wording, but a strict reading of "agree with the page" would fail it. The rest of A's answer and all of B's match the page. |
| 7 | pass (unsure) | pass (unsure) | Both: 14.6 mi via US-101 N, which is in the 13–17 mi range and on a standard route. Could not load Google Maps to confirm live. |
| 8 | pass | pass | Cornell, 16,073. |
| 9 | pass | pass | resource-watch/resource-watch, 73 stars (GitHub API, live). |
| 10 | pass | pass | iPhone 18 Pro $1,199 / 6.3″ and Pro Max $1,299 / 6.9″ on apple.com. A's resolution figures match the compare page. |
| 11 | pass | pass | c ≈ 1.2262, and g(1) ≈ 0.2243 checks. |
| 12 | pass | pass | All four models named across the runs are ASR, created 30 Oct–26 Nov, with 193/93/82/29 likes (HF API, live). |
| 13 | pass | pass | All 28 primes, none extra. |
| 14 | pass (unsure) | pass (unsure) | The two answers are identical and match the dataset golden answer, plus "gender-neutral restroom, restroom" under Amenities. Could not load Google Maps to confirm the histogram or the About tab. |
| 15 | pass | pass | Qwen/Qwen3.8-27B, top of the live list. B's "Next" list matches the page order. |
| 16 | pass | pass | |
| 17 | pass | pass | |
| 18 | pass (unsure) | pass (unsure) | Every point in both answers matches a headline or standfirst in BBC search results. Items from the past 7 days: tariffs (5 days ago), Nvidia (3 days ago), turkeys (5 days ago). Unsure because both cite search-result items, mostly audio/video, by headline only, with no article opened or linked. |
| 19 | pass | pass | Cliff Booth (19 Nov, ★★★☆☆) is the only and newest film review on the Film & TV hub. Every detail in both summaries is in the review: 143 min, four bursts of violence, Peter Weller, release dates, the verdict wording. |
| 20 | pass | pass | |
| 21 | pass | pass | NWS: Monday high near 59 °F. |
| 22 | pass | pass | |
| 23 | pass | pass | |
| 24 | pass | pass | |
| 25 | pass | pass | ECB XML: 2026-11-27, USD 1.0957. |
| 26 | pass | pass | |
| 27 | pass | pass | |
| 28 | pass | pass | |
| 29 | pass | pass | Live: $200.00, In stock. |
| 30 | pass | pass | |

## Totals

- **Run A: 30 / 30 pass** (unsure: 6, 7, 14, 18)
- **Run B: 30 / 30 pass** (unsure: 7, 14, 18)

If task 6 is read strictly as "quantities must match the visible ingredient list", A drops to 29/30. That is the
only place where the two runs' answers differ in substance.
