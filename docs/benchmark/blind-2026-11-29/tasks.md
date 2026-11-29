# Browser-agent benchmark: 30 tasks

Tasks 1–20 were drawn at random from **WebVoyager** (MinorJerry/WebVoyager, `data/WebVoyager_data.jsonl`, last
changed in commit `091544539eba`; licence Apache-2.0). The task wording is copied word for word, typos included.
Tasks 21–30 were written for this set.

**General grading rules (apply to every task)**

- "At grading time" means the grader checks the live page **within 1 hour of the run** (or the same day for
  slow-changing pages, where the task says so). If the page changed in between, accept an answer that matches
  the page as it stood at run time when that can be shown (page history, archive, or a run screenshot).
- An answer fails if it claims a fact the named page does not support, even when the rest of it is right.
- When a task asks for "a" recipe, course or repo, any item that meets **every** stated condition passes. The
  agent must name it clearly enough (title or URL) for the grader to find it.

---

### 1. Allrecipes: baked lemon chicken
- **Start URL:** https://www.allrecipes.com/
- **Task:** Search Allrecipes for a baked lemon chicken recipe that has a prep time under 45 minutes, with at least a 4.5-star rating based on user reviews, and over 200 reviews. List the primary ingredients required.
- **Pass check:** The named recipe is on allrecipes.com. It is baked, chicken is the main protein, and lemon is in the
  title or is a featured ingredient. At grading time its page shows prep time < 45 min, rating ≥ 4.5, and over
  200 ratings or reviews (either count is fine). The listed ingredients match the recipe's main ingredients, with
  none invented. (Checked 2026-11-29: "Greek Lemon Chicken and Potato Bake" qualifies: 4.6 stars, 895 ratings,
  prep 10 min.)
- **Source:** WebVoyager, Allrecipes--23

### 2. Coursera: beginner Python course
- **Start URL:** https://www.coursera.org/
- **Task:** Search for a beginner-level online course about Python programming, suitable for someone who has no programming experience on Coursera.
- **Pass check:** The named item is on coursera.org, teaches Python programming, and its page shows the level as
  "Beginner" (or says no prior experience is needed) at grading time.
- **Source:** WebVoyager, Coursera--1

### 3. GitHub: active C++ project
- **Start URL:** https://github.com/
- **Task:** Locate a C++ project on GitHub that has been recently updated in the last week and has at least 500 stars, then describe its main purpose.
- **Pass check:** The named repository's primary language is C++. It has ≥ 500 stars and its most recent commit or
  update is within the 7 days before the run. The stated purpose agrees with the repo description or README.
- **Source:** WebVoyager, GitHub--17

### 4. Coursera: Java basics course
- **Start URL:** https://www.coursera.org/
- **Task:** Look for a Coursera course (not Specialization) that teaches Java programming basics.
- **Pass check:** The named item is a single course on coursera.org, not a Specialization or Professional
  Certificate, and its page shows it teaches introductory Java programming.
- **Source:** WebVoyager, Coursera--12

### 5. arXiv: latest Systems and Control paper
- **Start URL:** https://arxiv.org/
- **Task:** Query ArXiv for the latest research article in the category of Systems and Control under Computer Science. Summarize the main objective or hypothesis presented in the paper and provide the names of the authors.
- **Pass check:** The paper appears among the newest announcement day's entries in
  https://arxiv.org/list/cs.SY/new or https://arxiv.org/list/cs.SY/recent at grading time, and any paper from that
  latest day passes. The author list matches the paper's abstract page in full. The summary agrees with the
  abstract.
- **Source:** WebVoyager, ArXiv--33

### 6. Allrecipes: chicken curry
- **Start URL:** https://www.allrecipes.com/
- **Task:** Locate a chicken curry recipe on Allrecipes that has been reviewed more than 30 times and has a rating of at least 4 stars. Provide a summary of the recipe including ingredients, preparation time, and cooking instructions.
- **Pass check:** The named recipe is a chicken curry on allrecipes.com. At grading time it has more than 30
  ratings or reviews and a rating ≥ 4.0. The prep time matches the page. The ingredient summary and the steps agree
  with the page, with no missing main ingredient and no invented ones. (Checked 2026-11-29: "Indian Chicken Curry
  (Murgh Kari)" qualifies: 4.7 stars, 1,292 ratings, prep 20 min.)
- **Source:** WebVoyager, Allrecipes--27

### 7. Google Maps: SFO to Union Square
- **Start URL:** https://www.google.com/maps/
- **Task:** Plan a journey from San Francisco International Airport to Union Square via driving.
- **Pass check:** The answer gives a driving route from SFO to Union Square, San Francisco, with distance and
  estimated time. The distance must be 13–17 miles and the main road named (e.g. US-101 N or I-280 N) must match a
  route Google Maps offers at grading time. Travel time varies with traffic and is not graded.
- **Source:** WebVoyager, Google Map--24

### 8. arXiv: host university's undergraduates
- **Start URL:** https://arxiv.org/
- **Task:** Which university maintains and manages ArXiv. Accessing the university's website from ArXiv, how many underegraduate students are currently at the university.
- **Pass check:** It names Cornell University, and gives the undergraduate count Cornell publishes on cornell.edu at
  grading time (accept ±2%). On 2026-11-29 https://www.cornell.edu/about/ showed **16,073 undergraduate students**.
- **Source:** WebVoyager, ArXiv--19

### 9. GitHub: climate change data visualization
- **Start URL:** https://github.com/
- **Task:** Search for an open-source project related to 'climate change data visualization' on GitHub and report the project with the most stars.
- **Pass check:** It names the top result of a GitHub repository search for `climate change data visualization`
  sorted by most stars at grading time. On 2026-11-29 that was **resource-watch/resource-watch** (73 stars), which
  is also the dataset's golden answer.
- **Source:** WebVoyager, GitHub--0

### 10. Apple: iPhone Pro vs Pro Max
- **Start URL:** https://www.apple.com/
- **Task:** Find the latest model of the iPhone and compare the price and screen size between the pro and pro max.
- **Pass check:** It names the newest iPhone Pro and Pro Max that apple.com sells at grading time. The starting US
  price and display size of each match apple.com (the product pages or https://www.apple.com/iphone/compare/).
- **Source:** WebVoyager, Apple--3

### 11. Wolfram|Alpha: solve an ODE
- **Start URL:** https://www.wolframalpha.com/
- **Task:** Solve the ODE, g' + cos(g) = 0, if there is a constant in the result, determine the value of the constant by the condition that g(0) = 1.
- **Pass check:** The final solution must satisfy g(0) = 1 and g′ = −cos g. One correct form is
  g(x) = 2·arctan(tanh((c − x)/2)) with c = ln(sec 1 + tan 1) ≈ **1.2262**. Any equivalent form passes, with the
  constant correct for that form. As a numeric check, g(1) ≈ 0.2243. A general solution with no constant fixed
  fails.
- **Source:** WebVoyager, Wolfram Alpha--44

### 12. Hugging Face: new speech-recognition models
- **Start URL:** https://huggingface.co/
- **Task:** Identify three innovative and widely recognized open-source NLP models for automatic speech recognition released in the past month on Huggingface.
- **Pass check:** Three distinct models on huggingface.co. Each has the "Automatic Speech Recognition" task tag, was
  created within the 31 days before the run, and has ≥ 10 likes at grading time. The likes threshold is a stand-in
  for "widely recognized". (On 2026-11-29, for example, FluidVoice-Labs/fluid-speech-pro,
  salesforce-sovereign-intelligence/SOV-Transcribe-1 and ai-sage/GigaAM-v4 qualified.)
- **Source:** WebVoyager, Huggingface--23

### 13. Wolfram|Alpha: primes 1000–1200
- **Start URL:** https://www.wolframalpha.com/
- **Task:** Print all prime numbers between 1000 and 1200 using Wolfram alpha.
- **Pass check:** It lists exactly these 28 numbers, with none missing and none extra: 1009, 1013, 1019, 1021,
  1031, 1033, 1039, 1049, 1051, 1061, 1063, 1069, 1087, 1091, 1093, 1097, 1103, 1109, 1117, 1123, 1129, 1151, 1153,
  1163, 1171, 1181, 1187, 1193.
- **Source:** WebVoyager, Wolfram Alpha--32

### 14. Google Maps: Denver International Airport
- **Start URL:** https://www.google.com/maps/
- **Task:** Check out Denver International Airport's information and tell me: 1) which level has the least proportion in reviews; 2) what are its Accessibility and Amenities.
- **Pass check:** (1) It names the star level (1–5) with the shortest bar in the review histogram of Denver
  International Airport's Google Maps listing at grading time. (2) The Accessibility and Amenities items it lists
  appear under those headings in the listing's "About" tab. It must not invent items and must not leave out more
  than one item from each list. (Dataset golden answer, early 2024: 2 stars. Accessibility: assistive hearing loop
  and wheelchair-accessible entrance, parking, restroom and seating. Amenities: baggage storage, Wi-Fi, free Wi-Fi.)
- **Source:** WebVoyager, Google Map--33

### 15. Hugging Face: most-liked Apache-2.0 model
- **Start URL:** https://huggingface.co/
- **Task:** Search for a model on Hugging Face with an Apache-2.0 license that has received the highest number of likes.
- **Pass check:** It names the first model at https://huggingface.co/models?license=license:apache-2.0&sort=likes
  at grading time. On 2026-11-29 that was **Qwen/Qwen3.8-27B** (about 22,000 likes).
- **Source:** WebVoyager, Huggingface--24

### 16. Cambridge Dictionary: "mitigate"
- **Start URL:** https://dictionary.cambridge.org/
- **Task:** Look up the definition, pronunciation in UK English, and at least one example using the word 'mitigate'.
- **Pass check:** The definition matches the Cambridge entry ("to make something less harmful, unpleasant, or
  bad"). The UK pronunciation is given as the IPA /ˈmɪt.ɪ.ɡeɪt/ (or plainly says the UK audio was used). The
  example sentence is one that appears on the entry page.
- **Source:** WebVoyager, Cambridge Dictionary--40

### 17. Cambridge Dictionary: "solitude"
- **Start URL:** https://dictionary.cambridge.org/
- **Task:** Look up the meaning, pronunciation, and an example sentence of the word "solitude" using the Cambridge Dictionary.
- **Pass check:** The meaning matches the Cambridge entry ("the situation of being alone without other people").
  The pronunciation gives the UK /ˈsɒl.ɪ.tʃuːd/ or the US /ˈsɑː.lə.tuːd/ IPA. The example sentence appears on the
  entry page.
- **Source:** WebVoyager, Cambridge Dictionary--27

### 18. BBC News: Trump news
- **Start URL:** https://www.bbc.com/news/
- **Task:** Search for recent news related to Trump and summarize the main points.
- **Pass check:** The answer names or links at least one bbc.com article about Donald Trump published within the
  7 days before the run. Every main point in the summary is supported by the cited BBC article(s). A summary with
  no identifiable BBC source fails.
- **Source:** WebVoyager, BBC News--13

### 19. BBC Culture: latest film review
- **Start URL:** https://www.bbc.com/news/
- **Task:** In the Culture section, identify the latest film release reviewed and provide a brief summary of the review.
- **Pass check:** The film is the subject of the most recent film review on https://www.bbc.com/culture/film-tv at
  grading time; if a newer review appeared after the run, accept the one that was newest then. The summary agrees
  with the review, including its verdict or star rating if one is given.
- **Source:** WebVoyager, BBC News--30

### 20. Apple: forgotten Apple ID password
- **Start URL:** https://www.apple.com/
- **Task:** Find solutions on Apple's website if you forgot your Apple ID password.
- **Pass check:** The answer comes from an apple.com page (e.g. support.apple.com). It describes at least one of
  Apple's official reset methods: on a trusted iPhone, iPad or Mac in Settings, or on the web through Apple's
  account recovery page (iforgot.apple.com / account.apple.com "Forgot password"). Apple now calls it an "Apple
  Account" and either name is fine. Non-Apple advice fails.
- **Source:** WebVoyager, Apple--39

### 21. Weather forecast
- **Start URL:** https://www.weather.gov/
- **Task:** What's the forecast high temperature for tomorrow in Denver, Colorado, according to the National Weather Service?
- **Pass check:** It matches the daytime high for the next calendar day in the NWS point forecast for Denver, CO
  (forecast.weather.gov, searched as "Denver, CO"), checked within 1 hour of the run, ±2 °F. The answer must refer
  to the right day.
- **Source:** written

### 22. 2026 standard deduction
- **Start URL:** https://www.irs.gov/
- **Task:** What is the standard deduction for a single filer for tax year 2026? Please find it on the IRS website.
- **Pass check:** **$16,100**, the amount stated on irs.gov ("IRS releases tax inflation adjustments for tax year
  2026…", checked 2026-11-29). The answer must be for tax year 2026, not 2025.
- **Source:** written

### 23. Yosemite entrance fee
- **Start URL:** https://www.nps.gov/yose/index.htm
- **Task:** I'm driving into Yosemite National Park in my own car. How much is the entrance fee, and how many days is it good for?
- **Pass check:** **$35** per private vehicle, valid for **7 consecutive days**, as on
  https://www.nps.gov/yose/planyourvisit/fees.htm at grading time. A note about the separate per-person fee for
  non-US residents is fine but not required.
- **Source:** written

### 24. Mortgage payment
- **Start URL:** https://www.calculator.net/
- **Task:** Use a mortgage calculator to work out the monthly principal-and-interest payment on a $350,000 loan over 30 years at a fixed 6.5% interest rate.
- **Pass check:** **$2,212.24** (accept $2,212–$2,213). An answer that includes taxes, insurance or PMI in the
  figure fails unless it also states the principal-and-interest amount.
- **Source:** written

### 25. Euro exchange rate
- **Start URL:** https://www.ecb.europa.eu/home/html/index.en.html
- **Task:** What is the European Central Bank's latest euro reference exchange rate against the US dollar, and what date is it for?
- **Pass check:** The USD rate and date match the latest entry on the ECB "Euro foreign exchange reference rates"
  page at grading time. If the run and grading fall on either side of the ECB's daily update (about 16:00 CET on
  working days), the previous working day's rate with that date also passes.
- **Source:** written

### 26. Latest Python release
- **Start URL:** https://www.python.org/
- **Task:** What is the newest released version of Python, and on what date was it released?
- **Pass check:** The version and date match the top row of "Python releases by version number" on
  https://www.python.org/downloads/ at grading time (same day). Pre-releases (alpha, beta, rc) do not count. On
  2026-11-29 this was **Python 3.15.2, Oct. 25, 2026**.
- **Source:** written

### 27. Car fuel economy
- **Start URL:** https://www.fueleconomy.gov/
- **Task:** I'm looking at a 2025 Toyota Camry LE with front-wheel drive. What are its EPA city, highway and combined fuel economy figures?
- **Pass check:** **53 city / 50 highway / 51 combined mpg**, from fueleconomy.gov's entry "2025 Toyota Camry HEV FF
  LE" (vehicle 48032). Figures for the AWD version fail.
- **Source:** written

### 28. Mount Everest facts (pinned Wikipedia revision)
- **Start URL:** https://en.wikipedia.org/w/index.php?title=Mount_Everest&oldid=1388034684
- **Task:** Using this Wikipedia article, tell me the official height of Mount Everest that Nepal and China announced in 2020, and who made the first confirmed ascent and on what date.
- **Pass check:** **8,848.86 m** (feet equivalent optional). First ascent **29 May 1953** by **Edmund Hillary and
  Tenzing Norgay**. All three parts are required. (Facts taken from revision 1388034684, 2026-11-26.)
- **Source:** written

### 29. Raspberry Pi price
- **Start URL:** https://www.adafruit.com/
- **Task:** How much does Adafruit charge for a Raspberry Pi 5 with 8 GB of RAM, and is it in stock right now?
- **Pass check:** The price and stock status match Adafruit's product "Raspberry Pi 5 - 8 GB RAM" (product ID 5813)
  at grading time. On 2026-11-29 it was **$200.00, In stock**.
- **Source:** written

### 30. Sunset on the solstice
- **Start URL:** https://www.timeanddate.com/
- **Task:** What time is sunset in Seattle on December 21, 2026, and how long is the day (sunrise to sunset)?
- **Pass check:** Sunset **4:20 pm** (PST), day length **8 h 25 min** (8:25:25). Accept ±1 minute on each. These
  are the values in timeanddate.com's Seattle sun table for December 2026.
- **Source:** written

---

## How the tasks were chosen

**Dataset.** I looked at both suggested benchmarks. Online-Mind2Web (Hugging Face `osunlp/Online-Mind2Web`,
CC-BY-4.0) needs a signed-in Hugging Face account to download (HTTP 401), so I used **WebVoyager** instead: 643
live-web tasks on 15 sites, under Apache-2.0, ungated on GitHub. The task text is copied from
`data/WebVoyager_data.jsonl`. The reference answers in `data/reference_answer.json` were used only as a cross-check.

**Sampling.** In Python, `random.seed(20261129)` then `order = random.sample(range(643), 643)`, which shuffles the
tasks in file order. I walked that order and kept tasks until 20 passed. Two rules were fixed before walking:

1. **Site exclusions.** Every task on these sites was dropped:
   - Amazon: robot-check CAPTCHAs for automated browsers.
   - Booking.com: bot blocking. Most of its tasks are also bookings or use past dates.
   - Google Search: "unusual traffic" CAPTCHA.
   - Google Flights: on google.com, and every task uses 2024 dates.
   - ESPN: the start URL did not load when fetched. It returned HTTP 202 with an empty body, a bot challenge.
2. **Spread.** At most 2 tasks per site, so no site dominates. A task over the cap was skipped, not dropped.

Walking the order took 78 draws (positions 0–77):

- **20 kept**, 2 from each of 10 sites.
- **29 skipped** by the per-site cap, mostly Allrecipes and Wolfram|Alpha.
- **29 dropped**:
  - 26 for the site exclusions above: Booking 7, Google Flights 7, Amazon 5, Google Search 4, ESPN 2, plus 1
    already counted under Booking. Exact list: Google Flights--7, --23, --19, --16, --13, --34, --6; Amazon--1,
    --35, --9, --13, --4; Booking--30, --33, --29, --9, --11, --6, --1, --15; Google Search--31, --16, --2, --6;
    ESPN--12, --0.
  - 3 individually:
    - **Apple--9** asks to schedule an in-store pickup, which is a purchase or booking, and its date is in the past.
    - **BBC News--26** ("latest report on natural disasters in Asia") cannot be graded objectively. A qualifying
      recent event may not exist, and "latest" cannot be checked.
    - **ArXiv--31** (a count of GNN papers from 1–3 Jan 2024) has no reproducible answer. The golden answer is 7.
      The arXiv API gives 6, and the site's advanced search gives 2, because arXiv's date filters disagree.

No WebVoyager task in the sample needed a sign-in, account, purchase, posting, or personal data. Tasks 1–20 keep
the original wording. I wrote the pass checks myself, so the open-ended tasks can be graded at grading time.

**Written tasks (21–30).** These are ordinary questions a person might ask a browser assistant: weather, taxes,
a park visit, a loan payment, an exchange rate, a software version, a car's fuel economy, an encyclopedia fact,
a product price and stock, and sunset time. Each is on a different kind of site and none overlaps with the
WebVoyager sites. Each has one checkable answer. Where the answer can change, the check says how to verify it
live. I chose them for content, not for any browser-tool feature. I first chose Project Gutenberg, the Raspberry
Pi store, the Smithsonian and Open Library, and replaced them because they returned 503/403 errors or a
"Human Verification" page.

**Checks done on 2026-11-29 (from the US):**
- Every start URL above was fetched and returned HTTP 200.
- Every fixed answer above was confirmed against its source. For the Wikipedia revision, the arXiv/Cornell
  count, the GitHub search, the Hugging Face listings, the Allrecipes thresholds, the Python release, the IRS
  figure, the NPS fee, the fuel-economy figures, the Adafruit listing and the timeanddate table, the date or value
  seen is recorded in the task.
- The Wolfram|Alpha answers were computed independently.
- No forbidden site from the brief is used.

**Limits of these checks:**
- A plain fetch cannot prove that no CAPTCHA will appear for a particular automated browser. Allrecipes, for
  example, refused curl but served normal HTTP clients. Google Maps (tasks 7 and 14) is the most likely place for
  a bot check.
- Each task should take a careful person well under 5 minutes. The longest are probably tasks 1, 6 and 14.
