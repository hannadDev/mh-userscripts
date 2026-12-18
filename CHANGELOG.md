__Map Cost Estimator__

v1.5.0
- Added option to hide completed goals
- Added cost breakdown popup
- Added link to open the map

v1.4.1
- Auto input of map cost and RMD cost when showing a new map

v1.4.0
- Added reserve feature for hunters

v1.3.0
- Added status to map goals which includes invited and paid

v1.2.0
- Added historic data for maps and RMD prices
- Added individual price update button for each item

v1.1.2
- Fixed initial values of samePriceSlots

v1.1.1
- Fixed map-cost-estimator width changing after dragging it

v1.1.0
- Added same slot prices as default for pricing leech slots
- Minor fixes in CSS

v1.0.0
- Initial version of the script. Map Cost Estimator with historic prices for items & mice, as well as ability to store maps done and view them later.

__Journal Log Tracker__

v1.4.4
- Updated styling to match the other scripts (themed popup and buttons, dark mode support)

v1.4.3
- Fixed issue for when SEH loot counter script is active at the same time

v1.4.2
- Changed pagination into a scrollable table

v1.4.1
- Fixed an issue grabbing the date due to a removed space from the date string in the journal log

v1.4.0
- Added export/import feature to be able to grab logs from other devices

v1.3.3
- Minor fix to accomodate for the added fields from mlial script

v1.3.2
- Fixed a small issue in calculating of estimate log when overdue

v1.3.1
- Skip over missed logs after 8 hours and show the next estimated one instead

v1.3.0
- Correctly parse 0 in rows, add commas to gold and points
- Support for Mousehunt Improved dark mode

v1.2.2
- Fixed script to work properly on Journal.php page as well (removed onPageChange and used MutationObserver instead)

v1.2.1
- Fixed a small issue in log deletion caused by previous push

v1.2
- Fixed an issue with entryId being a string causing issues when comparing and setting lastSavedEntryId
- Added Gold/Points scraping from entry
- Added First/Last buttons to pagination

v1.1
- Added pages count to pagination

v1.0
- Added Pagination
- Sorted in descending order

v0.9
- Added confirmation to log deletion

v0.8
- Added button to delete logs

v0.7
- Added manual fetch button

v0.6
- Fixed issue that prevented scraping properly

v0.5
- Fixed another issue in scraping dates but this time around 12am

v0.4
- Fixed issue with calculating date if 12 pm

v0.3
- Removed StaleBait and Entry from being saved in the object
- Fixed log # from being all 1s
- Fixed subtitle text

v0.2
- Fixed possible issue from scraping other players' journals
- Changed "Ready!" to showing how much time has passed since expected log time to appear

v0.1
- Initial version of the script. Timer & button to view log list, and ability to view each of the past logs.


__Golem Visit Stats__

v2.1.4
- Added support for the new winter area (QuestWinterSkyRaid)

v2.1.3
- Event data now falls back to a second host if the first one can't be reached

v2.1.2
- Updated styling to match the other scripts (themed popup and buttons, dark mode support)
- Fixed 12 am being read as 12 pm when calculating hours until max aura
- Event data is now loaded from a different host

v2.1.1
- Fixed another issue in calculating hours unitl max aura

v2.1.0
- Added buttons to show previous years' data cached

v2.0.9
- Fixed an issue in calculating hours until max aura

v2.0.8
- Even more fixes to scraping area names for hats/scarves (send halp pls)

v2.0.7
- More fixes to scraping area name for hats/scarves

v2.0.6
- Fixed issue with calculating when to reach max aura time

v2.0.5
- Fixed issue related to scraping area name for hats/scarves

v2.0.4
- Fixed small issue when previously refactoring

v2.0.3
- Extracted some extra code to be added to external libraries

v2.0.1
- Rehauled the script to use external resources (scripts/stylesheets/json)

v1.9.0
- Added hats & scarves counter (Grabbed from logs when visiting camp page & stored locally)
- Enhanced UI

v1.8.2
- Accounted for offsets of 15/30/45 minutes off of UTC

v1.8.1
- Added timezone offset to date parsing to attempt to fix the 1 hour offset issue

v1.8
- Used custom popup instead of alert

v1.7
- Avoid using Date.parse() to try and fix for Safari browser
- Fixed issues that occur from untrimmed strings before parsing dates

v1.6
- Added max hunt tracker until shutdown.

v1.5
- Fixed issue in parsing date when it is already 12pm, it would add 12 resulting in an error parsing 24 as the hours.
- Added logs that appear when isDebug variable is true

v1.4
- Added max hunts counter below hunts needed in order to see if max aura is achievable.
- Changed message for players who have already achieved max aura.

v1.3
- Fixed math formula for hunts

v1.2
- Removed logs

v1.1
- Optimized calculateAura calls to changing page and hunting instead of all requests

v1.0
- Fixed parsing hours as int before adding 12

v0.9
- Fix constant issue
- Ceil hunts

v0.8
- Minor fix to modifying constant issue

v0.7
- Fixed max aura tooltip disappearing on any request