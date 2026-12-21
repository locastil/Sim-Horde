"""
The shared Sim Horde world, kept by the coordinator.

The world advances one month (an epoch) at a time. Each epoch is split into shards, a handful of nations
each; volunteers' workers run the shards (world_kernel.run_shard) and send back each nation's month plus
the shard's new state. When every shard is back, the coordinator runs the month's politics, moves
refugees, writes the headlines, and opens the next month. A shard that isn't returned in time goes to
someone else, so one dropped volunteer never stalls the world for long.

Real countries and real statistics (World Bank, through world/world_data.py); no real people. Leaders are
named only by office ("the President of Brazil") and parties by broad family ("the Conservatives"), so
every event is something that could plausibly happen there, never a claim about an actual person.
The political events are drawn at the rates history shows:

  * coup attempts: about 3 a year worldwide in the 2010s (Powell & Thyne coup data), about half succeed
  * new civil conflicts: a few a year (UCDP/PRIO armed conflict data); about 50 active in a recent year
  * elections on a fixed rhythm in democracies; protest waves, crackdowns, democratic backsliding,
    transitions and border standoffs at rough base rates

The world-level rates are fixed to those totals; which nations they land on depends on the simulation:
stress, rudeness, hardship, inequality and instability make a nation likelier to be the one.
"""
import json
import math
import os
import re
import sys
import random
import threading
import time

import world_kernel as WK

HERE = os.path.dirname(os.path.abspath(__file__))


# Stability and event risk measured against each country's own usual stress rather than the world's average (being
# tested by drift_test.py, Nov 2026; off until it passes). STAB_OWN: stability falls when stress rises above the
# country's own normal (a three-year memory). EVENT_OWN: the share of event risk that does the same (0 = world average).
STAB_OWN = True        # version B passed the drift test (Nov 2026): 2% at the stability floor after ten years, against 22%
EVENT_OWN = 0.5
NORM_KEEP = 0.5 ** (1 / 36)
SHOW_RAW = True        # the site shows the simulation's own happiness numbers, as it computes them: trusted as they
                       # are, with no ruler from the surveys. (The ruler, set once at day one, is still worked out and
                       # used inside the world for spotlight and migration, and its fit is published for comparison.)
# Stability anchor: each country's happiness starts at its real survey level. At the end of the warm-up, the gap
# between the survey and what the simulation works out from the real conditions (what the model can't see: culture,
# faith, how people answer surveys...) is kept as the country's anchor, added to its simulated happiness from then
# on and never changed. From day one only the simulation moves happiness: changes in conditions raise or lower it.
# (Starting accuracy against the surveys is then exact by design; accuracy means tracking how countries change.)
STABILITY_ANCHOR = True
# Dec 10, 2026: the anchor moves a country along the happiness curve (10 x sigmoid, world_kernel.py) instead of adding
# points after it. Rich countries' own numbers sit near the curve's flat top (the US at 9.3, Germany 9.6), and adding
# -2.5 points kept them there: the same push moved the US a third as much as a middle-income country, Germany a sixth,
# and the US hardly moved in ten simulated years (real year-to-year swing about 0.12; simulated about 0.03). On the
# curve, each country sits where its real level sits, so it starts exactly where it did and moves as the curve moves there.
ANCHOR_ON_CURVE = True
ANCHOR_MIX = 2 / 3   # 1: fully on the curve; 0: points added as before Dec 10; in between, a blend. Two thirds since Dec 14, 2026:
                     # both the swing test and the 2015-2024 history test picked it (the full curve made the US swing 0.10 a year, real 0.04)
WARMUP = 3                           # hidden months before day one, so the simulated people settle in first
REGION_CAP = 480_000                 # people in one region of a job: under the worker's limit of 500,000


def conflict_detail(x, N):
    """Who a country is fighting, from the real-world conflict data (world/today.json): the states it is at war
    with, whether there's also fighting inside the country, and the armed groups named in it (UCDP)."""
    w = [c for c in x.get("wars_with", []) if c in N]
    return dict(conflict_with=w, conflict_civil=bool(x.get("civil", x.get("kind") != "war" or not w)),
                conflict_groups=list(x.get("groups", []))[:6])


def sim_version():
    """The simulation's version, stamped on each new world (sim_version.txt). generation.model.restart: the middle
    number goes up when the model changes (the last goes back to 0); the last goes up each time the world is
    started fresh (fresh_real_world.bat does that)."""
    try:
        return open(os.path.join(HERE, "sim_version.txt"), encoding="utf-8").read().strip() or None
    except OSError:
        return None
# the world's saved state: data\world_state (in its own folder: it changes every month), or the old place until the
# coordinator moves it there on its next start (only the coordinator moves it, so a test can never move it from under
# a running world)
STATE_DIR = os.path.join(HERE, "data", "world_state")
if not os.path.isdir(STATE_DIR) and os.path.isdir(os.path.join(HERE, "world_state")):
    STATE_DIR = os.path.join(HERE, "world_state")
# A world started in the past, for checking the simulation against what really happened (hindcast_tune.py): its
# figures come from another folder (SIM_WORLD_DIR, e.g. world_2014), file by file, falling back to world\ for any
# file it doesn't have; SIM_START ("2014-12") sets its first month. Unset, the world starts today as always.
def wfile(name):
    o = os.environ.get("SIM_WORLD_DIR")
    if o:
        p = os.path.join(o if os.path.isabs(o) else os.path.join(HERE, o), name)
        if os.path.exists(p):
            return p
    return os.path.join(HERE, "world", name)


def start_month():
    s = os.environ.get("SIM_START")
    if s:
        y, m = s.split("-")
        return time.struct_time((int(y), int(m), 1, 0, 0, 0, 0, 1, -1))
    return time.localtime()


EPOCH_DAYS = 30
SHARD_AGENTS = 40_000       # one piece of the world: small enough for a phone to run a month in seconds
NATION_MAX = 40_000         # the most simulated people any one nation gets (so every piece fits a phone)
STALE_SECS = 10 * 60
CHECK_WAIT = 120            # a spot check waits this long for a second volunteer; then the first run stands (unchecked)
CHECK_SHARE = 0.10          # share of pieces run twice, by different volunteers, to check each other

# Levels of detail. The Low level is the world above: every nation, small pieces, finished every month so the
# world never stalls. Each finer level simulates the same nations with more people (mult x the Low count),
# split into regions and packed into pieces sized for the devices that can run them. Devices pick up the finest
# piece they can handle once the month's Low pieces are out; a nation finished at a finer level this month is
# simulated (and shown) at that level. Detail pieces keep their state on the device that ran them, so only a
# few numbers cross the network each month; a piece that changes hands starts fresh and warms up first.
LAYERS = [dict(name="Low", mult=1, piece=SHARD_AGENTS),
          dict(name="Medium", mult=4, piece=40_000),       # phone-sized pieces
          dict(name="High", mult=16, piece=250_000),       # computers' browsers and smaller GPUs
          dict(name="Ultra", mult=64, piece=500_000)]      # big GPUs
WARM_MONTHS = 3             # a detail piece counts once it has run this many months in a row from its own state
HOLD_SECS = 45              # at the start of a month, a detail piece waits this long for the device that holds its state
# The strength of every variable that moves the world once it starts from the real data: everything that weighs on
# people or eases things for them (conflict, prices, good news, aid, sanctions, health, working hours, exclusion...),
# education and wealth, people leaving and why, refugees fleeing, births falling with income, swings in growth, what
# headlines do to markets, and jobs lost to automation. 1.0 = full strength; 0.5 = half (Dec 2026: at full strength a
# twenty-year run grew Bhutan sixty-fold and emptied 79% of Pakistan). How often things happen is unchanged.
# Dec 7, 2026: 0.75 after the strength check (strength_check.py): on real 2015-2023 conditions every strength matched the
# surveys about equally; 0.75 moved happiness year to year at the real pace (0.130 a year against a real 0.131).
TRAJECTORY = 0.75
# development and investment (world/development.json; development_test.py, Dec 18, 2026): each month every country's
# usual pace moves toward what the real rules say for it: poorer countries catch up, school lifts growth, and investment
# from abroad adds 0.12 points of growth per 1% of GDP (investment itself is drawn by trade, recent growth and size).
# The rules are centred, so the world's average pace stays as it was; only who grows faster or slower changes.
# Tested on 2012-2024 (153 countries): error in income per person 0.222 against 0.361 for fixed paces.
# pull: share of the way a year (0.35 tested best). help: a game rule, not from data: a helper's spotlight draws this
# much extra investment (% of GDP) while it lasts.
# world_pace: the average the targets are centred on, the real 2012-2024 average growth of 195 countries' economies
# (World Bank, income per person times people: 2.66% a year, 1.50% per person). Before Dec 20, 2026 it was the
# simulation's own current average, which drifted down to 0.8% by 2191.
DEVELOPMENT = dict(on=True, pull=0.35, help=2.0, world_pace=2.66)
# the future made visible (Dec 18, 2026), so a world in 2150 doesn't look like 2026:
#  - city lights: each country's night lights scale with its whole economy (income per person times people) since the
#    start, to the power 1.5: nights brighten about 1.5% for each 1% of GDP (Beyer, Hu and Yao, IMF/World Bank, VIIRS).
#  - sea level: the IPCC's middle path (AR6, SSP2-4.5 medians, metres above 1995-2014): 0.09 in 2030, 0.20 in 2050,
#    0.56 in 2100, 0.92 in 2150, then on at the 2100-2150 pace.
#  - technology eras and building projects: game rules, not data. An era is invented when the richest tenth of
#    countries reach its income (dollars a person, PPP) and reaches each country when its own income does; projects
#    are built where economies are rich and growing, sea walls where the sea has risen, spaceports and fusion plants
#    once their era has come.
FUTURE = dict(on=True, glow_elast=1.5, projects_per_year=0.12, keep=150)
SEA_LEVEL = [(2005, 0.0), (2030, 0.09), (2050, 0.20), (2100, 0.56), (2150, 0.92)]
ERAS = [   # (income, short name, invented, reaches a country)
    (90e3, "self-driving vehicles", "Self-driving vehicles now carry most traffic in the world's richest countries.", "Self-driving vehicles take over the roads of {c}."),
    (130e3, "fusion power", "The first fusion power plants join the grid.", "{C} switches on its first fusion power plant."),
    (190e3, "robot workers", "Robots now do most factory and farm work in the richest countries.", "Robots take over most factory and farm work in {c}."),
    (280e3, "gene cures", "Gene therapies can now cure most inherited diseases.", "Gene therapies that cure inherited diseases reach hospitals in {c}."),
    (420e3, "lab-grown food", "Lab-grown food becomes cheaper than farming; fields begin returning to forest.", "Lab-grown food replaces most farming in {c}."),
    (650e3, "Moon bases", "Permanent bases open on the Moon.", "{C} opens its own base on the Moon."),
    (1.0e6, "Mars cities", "The first cities on Mars are founded.", "Settlers from {c} found a city on Mars."),
    (1.6e6, "orbital industry", "Factories in orbit now make much of the world's high-tech goods.", "{C} builds factories in orbit."),
    (2.5e6, "asteroid mining", "Asteroid mines now supply most of the world's metals.", "{C} starts mining asteroids."),
]
# What developments do for the countries that get them (Dec 18, 2026; a game rule, sized against the reforms in
# REFORM_FX, so a fusion plant counts for about as much as a minimum-wage law). Levers as in REFORM_FX: income (% more
# that people live on), stress, hale (years of healthy life), dens (crowding), hours (working hours a week).
#  - a finished project, built up over two years after it opens, for as long as it stands (a sea wall: nothing yet,
#    as the sea's damage isn't simulated). All projects together give at most +3% income.
#  - while a project is being built, the work lifts growth: each 1% of GDP spent raises output 0.4% (IMF public
#    investment estimates); a project costs its share of GDP (cost), spread over the years it takes.
#  - a technology era, built up over ten years after it reaches the country.
# Dec 18, 2026, technology and happiness test (tech_happiness_test.py: 147 countries, 2010-2017, tested on 2017-2023):
# as internet, electricity, phones and clean cooking spread, countries got no happier beyond what their income did, so
# developments help only through income, health and time (levers measured elsewhere), not by easing stress directly.
PROJECT_FX = dict(rail=dict(income=0.5), newcity=dict(income=0.5, dens=-0.03), solar=dict(income=0.3),
                  seawall=dict(), fusion=dict(income=0.8), spaceport=dict(income=0.3), elevator=dict(income=1.0),
                  seacity=dict(income=0.3, dens=-0.02))
PROJECT_COST = dict(rail=1.0, newcity=2.0, solar=0.5, seawall=0.5, fusion=1.0, spaceport=0.5, elevator=3.0,
                    seacity=1.5)   # % of GDP
BUILD_MULT = 0.4
ERA_FX = [dict(hale=0.2), dict(income=1.0), dict(income=1.0, hours=-1.0), dict(hale=2.0),
          dict(income=0.5), dict(income=0.5), dict(income=0.5), dict(income=0.5), dict(income=0.5)]
LANDLOCKED = set("AFG AND ARM AUT AZE BLR BTN BOL BWA BFA BDI CAF TCD CZE SWZ ETH HUN KAZ XKX KGZ LAO LSO LIE LUX MWI MLI MDA MNG NPL NER MKD PRY RWA SMR SRB SSD CHE TJK UGA UZB VAT ZMB ZWE SVK".split())
PROJECTS = dict(   # kind: (weight, years to build lo-hi)
    rail=(3.0, (4, 8)), newcity=(1.5, (8, 15)), solar=(2.5, (2, 3)), seawall=(2.0, (3, 6)),
    fusion=(2.0, (5, 8)), spaceport=(1.0, (4, 7)), elevator=(0.5, (12, 20)),
    # ocean settlements (Dec 20, 2026, a game rule): floating cities off the coast of countries with fusion power and
    # $150,000 a person, likelier the higher the sea has risen (room on land shrinks); like a new city, they add a
    # little income and ease crowding
    seacity=(1.0, (8, 14)))
# FLOW: the same for people moving between countries and for births: who leaves and why, people emigrating, refugees
# fleeing a war, births falling as incomes rise (split from TRAJECTORY Dec 6, 2026, so the two can be tuned apart:
# tune_strengths.py). 0.5 = half strength.
FLOW = 0.5
# The world's own trajectories, set from how the real world moved in 2011-2024 (World Bank figures via Our World in
# Data; Dec 7, 2026), so each condition changes at a real pace. Measured against a world run twelve years:
#   SWING       the year-to-year ups and downs of growth: real ones are about three times what the world had at half
#               strength (middle 80% of years within -3.2 to +2.8 points of a country's usual pace; the world: -1 to +0.4)
#   INFL_SWING  the same for prices (real: -2.4 to +5 points around a country's usual inflation; the world: -0.7 to +1.7)
#   OKUN        unemployment now follows the economy and stays there (Okun's law: about 0.4 points more unemployment a
#               year for each point of growth below the usual pace), drifting back toward the country's own level over
#               about five years (real: a typical country's unemployment moves about half a point from year to year;
#               the world had held it still)
#   NET_SPREAD  internet use closes this share of the gap to 98% a year (real: 6.7%; was 8%)
#   MIG_FLOW    people emigrating, at full strength (real: the 10% of countries losing the most lose 3.9 per 1,000 a
#               year; the world at half strength lost 2.0). Refugees stay at FLOW.
# Income's long-run growth (real: median 1.5% a year, middle 80% -1.1 to +3.9; the world: 1.9, -1.2 to +3.9),
# cities' growth and healthy-life gains already move at the real pace.
SWING = 1.5
INFL_SWING = 2.5
OKUN = dict(per_point=0.4, back=0.2)
NET_SPREAD = 0.067
MIG_FLOW = 1.0
# Universal basic income (ubi_month): now and then a government pays every adult the same monthly amount, funded by a
# flat tax on income. With a tax of t (a share of everyone's income) paying everyone t of the average income, the
# arithmetic is exact: inequality (Gini) falls to (1 - t) of what it was, and the income most people feel moves toward
# the average. The tax is the funding, so the budget stays where it was. Measured effects of real cash programmes, put
# in at half strength like every other variable (TRAJECTORY): less stress (Finland's 2017-18 experiment: recipients
# rated their lives about 0.5 points higher, with no fall in work; Kenya's long-term trial), and a small drag on growth
# from the higher tax. No country has a full national UBI today; the nearest were Iran's (2010) and Mongolia's (2010-12)
# near-universal cash payments, so it is rare: about one adoption every five years worldwide, likelier in democracies,
# in unequal countries and where automation has taken jobs; a debt crisis or a change of government can end it.
# Dec 18, 2026, against the real trials: the relief from less stress lasts about two years and then fades to nothing
# by the third (Finland and Kenya still saw it at two years; the largest US trial, OpenResearch 2020-23, saw well-being
# return to normal after the first year), leaving the lasting gain to the income it moves toward poorer people. The drag
# on growth is cut from 0.15 to 0.05: universal payments didn't reduce work (Alaska's dividend, Jones and Marinescu
# 2022; Kenya's village-wide trial), and what is left stands for the flat tax, which no trial tested.
UBI = dict(per_year=0.2, size=(0.08, 0.20), stress=0.06, growth=0.05, repeal_per_year=0.03, repeal_austerity=0.5,
           relief_full=24, relief_gone=36)
# Immigration and asylum laws: no fixed limits on who a country takes in. Each country has two laws, one for
# migrants and one for refugees (1.0 = as it starts; lower is stricter). Now and then a government tightens one,
# likelier the more newcomers have arrived lately and the more stressed its people are; or loosens one, likelier
# with an ageing population, few out of work and few recent arrivals. A law changes how strongly the country draws
# migrants, and its share of the refugees from a neighbor's war. (Everyone starts at 1.0: real immigration-policy
# figures are a next step.)
LAW_PER_YEAR = dict(tighten=4.0, loosen=6.0)     # world totals a year, each of the two laws: real changes since 1945 were 54% looser, 36% stricter (DEMIG POLICY, 6,500 changes in 45 countries; de Haas, Natter & Vezzoli 2018), so 6 loosenings a year to 4 tightenings (it was the other way round)
LAW_STEP = 0.75                                  # a tightening multiplies the law by this; a loosening divides by it
LAW_RANGE = (0.25, 2.0)
REFUGEE_MAX = 120.0         # the most of a war zone's people who flee in a year, per 1,000 (12%: about the worst ever seen)
# How much of a country a conflict touches. A minor conflict (UCDP: 25-999 battle deaths a year, like an insurgency in one
# region, or a border clash) weighs on a fraction of the country and drives few people abroad; a major one (1,000+)
# weighs on everyone. Before this, every conflict counted as a full-scale war: India's Kashmir insurgency sent 12% of
# Indians abroad a year in the simulation, against a real net migration of under 0.1%.
CONFLICT_WEIGHT = {1: 0.3, 2: 1.0}
# How many people a conflict reaches: most armed conflicts are local (an insurgency in one region, a border war),
# so in a big country only a small share of the people live with the fighting. Roughly: a minor conflict (25-999
# battle deaths a year) touches the daily lives of about 3 million people, a major one (1,000+) about 25 million;
# in a small country that is everyone. A rough first setting; the next step is real locations (UCDP GED).
CONFLICT_REACH = {1: 3e6, 2: 25e6}
# Where prices settle when nothing's going on: real data only once, at the start. Each country begins from its own
# typical inflation, the median of 2014-2024 (World Bank, world/inflation.json); after that its settling level is the
# world's own: it follows the country's simulated inflation with a memory of about eight years (a central bank that
# keeps prices steady earns trust; one that lets them run loses it). Never pulled back to real figures.
INFL_REAL_ANCHOR = True
ANCHOR_MEMORY = 1 / 96                     # how fast the settling level follows the country's own inflation, a month
# The world's own from the first month: real figures set the starting point only. After that,
#  - births and deaths start at each country's real rate and then fall as its simulated income rises (the
#    demographic transition: across countries, natural growth is about 0.7 points lower for each e-fold of income)
#  - migration: how many leave is the simulation's own answer, at the first month's real scale; where they go
#    follows the simulated pull of each place (richer, happier, at peace) and the diaspora that has built up there
#  - a country's usual growth follows its own simulated growth, with a long memory
OWN_WORLD = True
# Births and deaths (Dec 19, 2026): each country's natural growth is what real countries at its income have (the
# median in its income band), by the UN's projection for the year (World Population Prospects 2024, medium; 2100's
# after 2100), plus its own difference at the start, fading over NAT_CURVE years. Before, the rate only fell with each
# doubling of income, without a floor until -2%: countries that stayed poor kept high birth rates forever, rich ones
# slid to -2% a year (and that -2% added 2 points a year to their income per person: China reached $8 million each by
# 2191). Real today: about +3% a year in the poorest countries, about 0 above $25,000 a person.
NAT_CURVE = 25
# NAT_DRIFT: how much of the UN's fall over time at each income level is added on top of countries getting richer (the
# UN's projection already expects them to): checked from today's real countries with income per person growing 2% a
# year, 0.5 gives 9.67 billion people in 2050, 10.38 in 2080 and 10.40 in 2100 (UN: 9.66, 10.29 at the peak, 10.18);
# all of it gave 9.3 at the peak, none of it 13.7 in 2100.
NAT_DRIFT = 0.5
# NAT_LATE (Dec 20, 2026): the UN's projection ends in 2100; after it, birth rates at every income keep converging on
# the richest countries' level, over about this many years (the UN's long-range projections to 2300 assumed fertility
# converging everywhere). Before, the poorest kept 2100's +1.6% a year forever.
NAT_LATE = 50
# (A "survival income" below which populations shrank was tried on Dec 20, 2026 and taken out the same day at the
# owner's request: it wasn't from real data.)
BIRTH_TRANSITION = 0.7                     # percentage points of natural growth lost per e-fold rise in income
GROWTH_MEMORY = 1 / 120                    # how fast usual growth follows the country's own simulated growth, a month
REFUGEE_CAP = {1: 3.0, 2: REFUGEE_MAX}       # per 1,000 people a year
# Who actually leaves, beyond how many want to: tested on real 2015-2023 migration in migration_test.py and
# chosen on half the countries, scored on the other half (see the Model lab page). Standard units per country
# come from world/migration_vars.json; a country with no figure counts as typical.
# Ties abroad: the share of a country's leavers that go where its own emigrants already live (ties_test.py, chosen on
# half the countries of origin and scored on the other half, two decades of the UN's migrant counts: 0.9 to 1.0)
TIES = 0.9
TIES_ROOM = 0.05 / 12                     # the most a place takes in a month, as a share of its people
MIG_PUSH = dict(remittances=1.2, immigrants=1.5)      # in a broad range that scores about the same (0.43 vs 0.06 now)
# Day-to-day hardship beyond income: healthy life expectancy (WHO). Tested on real 2015-2023 happiness in
# happiness_test.py and happiness_test2.py, chosen on half the countries and scored on the other half (see the
# Model lab): a steady push on stress per standard unit of shorter healthy life; stronger settings and adding food
# insecurity (which comes from the same Gallup poll as the happiness surveys) did no better.
HAPPY_PUSH = dict(life_expectancy=0.1, working_hours=0.05)   # working hours: passed the variables test and the fair hours test, no region worse (Nov 2026)
# The United States, county by county. At the finer levels of detail the US's simulated people are split into its
# real counties (small neighbouring counties in the same state grouped together), each with its own conditions from
# the Census Bureau's American Community Survey (world/us_counties_data.py): hardship from the share below 150% of
# the poverty line, unemployment, crowding from population density, age, and broadband. Inequality stays at the
# national figure (no county figure in the source). Each county's conditions are the national ones moved by how far
# the county is from the national average, so the country as a whole stays where the Low level puts it.
COUNTY_NATION = "USA"
# Every other country, region by region. At the same finer levels, each country with regional figures splits into its
# regions from the Global Data Lab's Subnational Human Development Database (world/regions_data.py): a region's
# hardship moves from the national figure by how its income per person differs from the country's (on the same log
# scale the model uses for countries), and its day-to-day stress by how its life expectancy differs (as healthy life
# expectancy does between countries). Checked against the OECD's regional life satisfaction (Gallup World Poll),
# which the simulation never uses as an input. Regions run only where a volunteer's device runs the finer levels.
LE_SD = 7.0          # years of life expectancy per standard unit between countries, for the regional stress push
# Slow, steady gains: healthy life expectancy keeps rising every year, faster where it's lowest (catch-up), as it
# did before 2020 (WHO: world life expectancy +0.33 years a year 2000-2019; the poorest regions about +0.5, rich
# countries about +0.15). Each year's gain eases the life-expectancy stress by the same rule the starting figures use.
HEALTH_GAIN = dict(low=0.5, mid=0.3, high=0.15)   # years of healthy life gained a year: below, around and above the world's
HEALTH_GAIN_CAP = 12.0                             # at most this many years gained in all (no endless gains)
GUARD = dict(happy=1.5, civ=0.08, stress=0.5)    # a detail result far from the Low result for the same nation is ignored

# Nuclear war. The nine countries with nuclear weapons, and NATO (whose members a war with Russia would draw in).
# How likely: published estimates of nuclear use run from about 1% a year (the average of expert views gathered by
# Rodriguez, 2019) to around ten times lower (superforecasters; the Forecasting Research Institute's 2024 survey put a
# 10-million-death nuclear catastrophe before 2045 at 5% from experts, 1% from superforecasters). The world here sits
# between them: a small background risk between old rivals, much higher while a nuclear power is actually at war.
# How bad: four rungs, from Xia et al. (2022, Nature Food 3:586) for the smoke, direct deaths and famine of each size
# of war, and Robock et al. (2007) for how long the cold and dark last. A war's famine reaches every country, worst
# where food is scarce already and in the northern mid-latitudes, mildest in the southern hemisphere.
NUCLEAR_STATES = {"USA", "RUS", "CHN", "FRA", "GBR", "IND", "PAK", "ISR", "PRK"}
NATO = {"ALB", "BEL", "BGR", "CAN", "HRV", "CZE", "DNK", "EST", "FIN", "FRA", "DEU", "GRC", "HUN", "ISL", "ITA", "LVA", "LTU",
        "LUX", "MNE", "NLD", "MKD", "NOR", "POL", "PRT", "ROU", "SVK", "SVN", "ESP", "SWE", "TUR", "GBR", "USA"}
NUKE_RIVALS = [("USA", "RUS"), ("USA", "CHN"), ("IND", "PAK"), ("IND", "CHN"), ("USA", "PRK"), ("ISR", "IRN")]
# (part of "the wind": the world's rare events, tuned against what really happens. Dec 2026: the first world on these
# odds saw two nuclear uses in eight months, about 17% a year with four hot wars, 10-15 times the published estimates;
# the real world went through Russia-Ukraine, Israel-Iran and an India-Pakistan clash without one.)
NUKE_PER_YEAR = dict(background=0.0015,   # all the old rivalries together, with no war on
                     war=0.005,           # each war a nuclear power is fighting against a country without them (was 0.03)
                     war_nuclear=0.02,    # each war between two nuclear powers (was 0.08)
                     standoff=0.01)       # each border standoff between two nuclear powers
# rungs: share of first uses, soot (Tg), direct deaths, famine deaths worldwide, months the famine runs (Xia et al. 2022)
NUKE_RUNGS = [dict(name="tactical", p=0.60, tg=0.0, direct=(5e4, 1e6), famine=0, months=0, targets=1),
              dict(name="limited", p=0.25, tg=5.0, direct=27e6, famine=255e6, months=24, targets=50),
              dict(name="regional", p=0.10, tg=47.0, direct=164e6, famine=2.5e9, months=36, targets=150),
              dict(name="full", p=0.05, tg=150.0, direct=360e6, famine=5.3e9, months=48, targets=600)]
# Where the weapons fall: the biggest towns of each side (a tactical strike: the town of the other side nearest the
# front). Around each, a simple circle: the city destroyed (BLAST_KM), and a wider ring left uninhabitable by fallout
# (FALLOUT_KM), whose people must leave. Real fallout drifts downwind in long plumes and most of its radiation fades
# within weeks, but land can stay closed for decades (Chernobyl's exclusion zone is about 30 km across, still closed);
# here the whole ring stays closed for ZONE_YEARS, then shrinks back to the destroyed city over the next 20 years.
BLAST_KM = dict(tactical=2.0, city=6.0)
FALLOUT_KM = dict(tactical=25.0, city=50.0)
ZONE_YEARS = 10
# After a war: rebuilding. Fighting destroys homes, roads and power a little each month (DAMAGE_M, as a share of the
# country, by the conflict's size and how much of the country it reaches, up to DAMAGE_MAX). Once a ceasefire holds,
# the country rebuilds: some of what's left to repair is rebuilt each month, faster in years 4 to 10 when a country
# can put help to use (Collier & Hoeffler 2004: in the first three post-conflict years absorptive capacity is normal,
# then about double for the rest of the decade) and faster still with international aid. Rebuilding itself lifts the
# economy (the "peace dividend": most countries grow faster after a war, Hoeffler et al. 2011), while the damage
# still standing weighs on people. Refugees come home mostly one to three years after the fighting stops, then
# slowly (World Bank / UNHCR), and many never do. Peace is fragile: a third of civil wars recur within five years
# (Fontana et al.), so a country fresh out of a war is several times likelier to fall back into one.
DAMAGE_M = {1: 0.004, 2: 0.012}
DAMAGE_MAX = 0.7
REBUILD_M = 0.012              # of the remaining damage a month (half rebuilt in about 5 years without help)
RETURN_M = (0.008, 0.015, 0.002)   # share of a country's refugees abroad who come home a month: year 1, years 2-3, after
RELAPSE = 3.0                  # extra risk of a new conflict right after peace (x(1 + 3), fading over about 5 years)
# Education, exclusion and wealth (adopted Dec 2, 2026 after the drivers test, backtest/drivers_combos.json: the
# three together put countries in closer order to real life-satisfaction surveys, 0.833 against 0.813, picked on
# one half of the countries, held on the other, steady over ten simulated years). From world/drivers.json
# (world/drivers_data.py), each as a z-score across countries:
#   education: more years of real learning (World Bank, learning-adjusted years of school) ease hardship (pov)
#   wealth: inequality counts the richest 10%'s share of wealth (World Inequality Database) as well as income (ineq)
#   exclusion: a bigger share of people shut out of political power (Ethnic Power Relations) adds day-to-day stress
# Violence and a heavier weight on the gap were tested too, and made the match worse; they're not used.
DRIVERS = dict(edu=0.25 * TRAJECTORY, wealth=0.5 * TRAJECTORY, excl=0.05)   # excl is halved with the rest of pressure()
# The same, below the country: a province's schooling against its country's (Global Data Lab, mean years of school),
# a US county's degrees and income inequality against the US average (Census Bureau, ACS), and local inequality:
# how unequal a province's towns are (district GDP), or a town's own neighbourhoods (Meta's Relative Wealth Index),
# against the others in the same country or province. Exclusion stays one figure for the whole country.
LOCAL = dict(edu_sd=3.0, bach_sd=10.0, nohs_sd=6.0, gini_sd=0.035, spread=0.25 * TRAJECTORY)
PER_YEAR = dict(coup=3.0, conflict=3.5, protest=24.0, standoff=1.2, war=0.25)    # world totals a year
# share of protest waves that police break up or arrest (any), and that meet deadly force: Mass Mobilization data
CRACK_ANY = dict(dem=0.28, hyb=0.40, aut=0.55, mil=0.55)
CRACK_DEADLY = dict(dem=0.02, hyb=0.08, aut=0.15, mil=0.15)

# Markets and trade. Every country has a stock index (1,000 at the start) that moves each month with the world
# market, with what the simulation did there (people's mood and stress, protests, coups, conflict, elections)
# and with its trading partners. Big global moves come at rough historical rates (a crash of 20%+ about once a
# decade, a 10% correction every couple of years). Trade laws (tariffs, trade deals, sanctions, export bans)
# are drawn at rough yearly totals and change who trades with whom. Markets and trade feed back into the
# simulation: a falling market and sanctions add stress; sanctions push people to leave.
TRADE_PER_YEAR = dict(tariff=8.0, deal=5.0, sanctions=1.5, export_ban=3.0, lift=0.0)
MKT = dict(drift=0.0075, world_sd=0.03, crash=0.10, correction=0.45, rally=0.25)   # about 6-7% a year over the long run
SHOCK = dict(PROTEST=-0.03, CRACKDOWN=-0.015, COUP=-0.12, CONFLICT=-0.10, WAR=-0.12, PEACE=0.06, BORDER=-0.03,
             TRANSITION=0.03, BACKSLIDING=-0.06, OPENING=0.05, SANCTIONS=-0.10, TARIFF=-0.025, DEAL=0.025, BAN=-0.015,
             AID=0.01, MEDIATION=0.02, CONCESSION=0.01, REFORM=0.01, BOOM=0.04, RELIEF=0.02, LIFT=0.06, RAPPROCHEMENT=0.03,
             HEALTH=0.005, TECH=0.02, DEBT=-0.10, STORM=-0.03)
# Prices and growth. Each country starts from its real inflation and growth (World Bank, world/trade_data.py) and
# drifts back toward its usual level, with its central bank raising rates when prices run hot (which slows growth).
# Shocks: world energy and food price spikes (a few a decade), export bans, tariffs, sanctions (currency
# collapses), conflict, coups and crashes. Stagflation is high inflation with a stalling economy at the same time.
# Rising prices squeeze people: they add stress and make cost-of-living protests likelier.
ECON = dict(energy_spike=0.15, food_spike=0.2, stag_infl=6.0, stag_growth=0.5)
GOODS = ["rice", "wheat", "fertilizer", "cooking oil", "steel", "rare earth metals", "natural gas", "medical supplies",
         "sugar", "computer chips", "lithium", "corn"]
# How a government's grip shapes civil war (stab: 0 = falling apart, 1 = firm control). Strong states rarely see an
# insurgency take hold, and put down the ones that do faster (Fearon & Laitin 2003; Hegre & Sambanis 2006: state
# capacity is among the most robust predictors of onset). Before Dec 10, 2026 the grip counted half as much at onset
# and only as a step (x1.5 above stab 0.4) for ending, and China fought a 9-year insurgency from 2027.
WAR_SHARE_ON = True         # a minor conflict drags only on the region it reaches (World.war_share); on since Dec 10, 2026
GRIP_ON = False             # off: the war test (Dec 10, third version) found wars too short and too few with it (lasting 51-69% vs real 83%)
GRIP_ONSET = 3.0            # onset risk x exp(GRIP_ONSET * (0.5 - stab)): x0.47 at stab 0.75, x2.5 at 0.2 (was 1.5)
GRIP_END = (0.5, 2.0)       # ending chance x (a + b * stab): x0.9 at stab 0.2, x2.0 at 0.75 (was x1 or x1.5)
# El Nino and La Nina (ENSO, Dec 13, 2026). The tropical Pacific swings between warm (El Nino) and cool (La Nina) every
# few years, and each brings drought to some regions and floods or good rains to others. The index starts from the real
# one (NOAA's Oceanic Nino Index, world/enso.json: a very strong El Nino in late 2026) and runs on as the real one does
# (a model fitted to 1950-2026). Each country's share of each phase's drought, floods or good rains is from NOAA's and
# IRI's ENSO impact maps. Effects grow with the event's strength (degrees above 0.5) and with how much of the country
# lives off farming (poorer countries more):
#   drought: lower growth and higher food prices for a while, more stress, a few more people leaving
#   floods:  a little lower growth, more stress, more people leaving
#   good rains: a little higher growth and lower food prices
#   a strong El Nino also lifts world food prices a little
# A world started in the past follows the real index for as long as the record covers it.
ENSO_ON = True              # on since Dec 14, 2026, with the economic effects only (see ENSO_FX)
# stress and leave are 0: the 2015-2024 history test (enso_history_test.py) found the direct strain on people didn't bring the
# simulation closer to the real surveys; growth and food prices are checked against real data 1991-2024 (enso_econ_check.py)
ENSO_FX = dict(growth=0.24, infl=0.6, stress=0.0, leave=0.0, flood_growth=0.03, rain_growth=0.03, rain_infl=0.1, world_food=0.04)
_ENSO = None
# Ocean warmth in the shared world (Dec 20, 2026). Major tropical cyclones: coastal countries in the storm belts (by
# where the country lies: the real basins) are struck by a major cyclone about once a decade each, in their season.
# El Nino cuts Atlantic strikes and adds eastern Pacific ones, at the sizes calibrated on real seasons for the weather
# (skysim.js: x0.85 and x1.08 a degree of the index); they grow a little likelier as the world warms (more storms reach
# the strongest categories: +5% a degree, a rough reading of IPCC AR6). Each strike slows the country's growth for
# 15 years, adding up to 7.4% less income per person: Hsiang & Jina (2014), 6,700 cyclones, 1950-2008, "a 90th
# percentile event reduces per capita incomes by 7.4% two decades later", with no bounce-back. Strikes run at the shared
# strength (TRAJECTORY) like every other effect on growth. Fisheries: in an El Nino the cold, fish-rich water off
# South America warms and Peru's anchovy fishery collapses; growth falls in Peru, Ecuador and Chile (rough sizes:
# fishing and fishmeal are about 1-2% of Peru's economy, and catches fell by half or more in strong El Ninos).
CYCLONE_BASINS = {          # name, lat range, lon range, peak month (0-11), season spread (months), word for the storm
    "atlantic": ((8, 45), (-100, -55), 8.3, 1.4, "hurricane"),
    "east_pacific": ((8, 32), (-120, -85), 7.5, 1.5, "hurricane"),
    "west_pacific": ((5, 45), (100, 160), 8.0, 2.2, "typhoon"),
    "north_indian": ((5, 30), (50, 100), 9.8, 2.4, "cyclone"),
    "south_indian": ((-30, -5), (30, 120), 1.6, 1.6, "cyclone"),
    "south_pacific": ((-35, -5), (120, 200), 1.6, 1.5, "cyclone"),
}
CYCLONE = dict(on=True, per_year=0.1, years=15, drag=7.4 / 15, atl_enso=-0.165, epac_enso=0.08, warm=0.05)
FISH_ENSO = dict(PER=0.8, ECU=0.3, CHL=0.2)     # growth points lost in a strong El Nino (index 2 and up), less in weaker ones
WARMING = [[1950, 0.6], [2000, 0.9], [2023, 1.3], [2031, 1.5], [2051, 2.0], [2091, 2.7], [2200, 3.6]]   # as skysim.js (SSP2-4.5)


def warming_at(year):
    for k in range(1, len(WARMING)):
        if year <= WARMING[k][0]:
            (y0, t0), (y1, t1) = WARMING[k - 1], WARMING[k]
            return t0 + (t1 - t0) * max(0, year - y0) / (y1 - y0)
    return WARMING[-1][1]


def enso_data():
    global _ENSO
    if _ENSO is None:
        try:
            _ENSO = json.load(open(wfile("enso.json"), encoding="utf-8"))
        except Exception:
            _ENSO = {}
    return _ENSO


ENSO_LAG = (3, 9)           # drought and floods reach harvests, prices and people 3 to 9 months after the ocean warms or cools


def enso_effects(D, xs):
    """Each country's drought, floods and good rains from the index over the last months (xs: oldest first), averaged
    over the window ENSO_LAG months back. Before Dec 14, 2026 they followed the index the same month, so the 2015-16 El
    Nino's harm landed in late 2015 instead of with the failed harvests of 2016 (the history test, enso_history_test.py)."""
    win = xs[-(ENSO_LAG[1] + 1):len(xs) - ENSO_LAG[0]] if len(xs) > ENSO_LAG[0] else []
    out = {}
    for x in win:
        if abs(x) < 0.5:
            continue
        for kind, ws in D["patterns"]["el_nino" if x > 0 else "la_nina"].items():
            for c, w in ws.items():
                o = out.setdefault(c, {})
                o[kind] = o.get(kind, 0.0) + w * (abs(x) - 0.5) / max(1, len(win))
    return {c: {k: round(min(2.5, v), 3) for k, v in o.items()} for c, o in out.items()}


def enso_next(D, m, x, x1, rnd):
    """One month on for the index (m: the calendar month just reached, 0 = January): the fitted seasonal model."""
    e = rnd.gauss(0, D["noise"][m] * D["noise_mult"]) + D["skew"] * max(0.0, x) * D["noise"][m]
    return D["a1"][m] * x + D["a2"][m] * x1 + e - (D["dp"] if x > 0 else D["dn"]) * x ** 3


def grip_end(stab):
    if not GRIP_ON:
        return 1.5 if stab > 0.4 else 1.0
    return GRIP_END[0] + GRIP_END[1] * max(0.0, stab)
CONFLICT_END = 0.075         # chance a civil conflict ends in a given year... per month below
CONFLICT_END_M = 1 - (1 - 0.075) ** (1 / 12)
# Good news. Things go right too, not only wrong: governments pass social reforms, protests win concessions,
# corruption gets cleaned up, economies boom, harvests are good, debts are forgiven, sanctions are lifted after
# talks, rivals make up, health campaigns and new technology reach people. World totals a year below; each one eases
# stress (and the wish to leave) for a while. Checked against real counts (Dec 19, 2026), and all already matched:
#   boom 4: about 83 sustained growth takeoffs in 1957-1992 among about 110 countries (Hausmann, Pritchett & Rodrik
#           2005), about 2.4 a year, so about 4 for the world's 200
#   health 4: countries that eliminated at least one tropical disease went from 42 (2020) to 63 (mid-2026) (WHO)
#   relief 1.5: about 37 countries completed HIPC debt relief since 2000 (IMF), about 1.6 a year
# reform, lift, rapprochement and tech are still rough first settings, with no real count to check them against.
# anticorruption: 2 a year (Dec 8, 2026): countries whose Transparency International score rose 5+ points and held,
# 2012-2023, about 2 a year (it was 4)
GOOD_PER_YEAR = dict(reform=14.0, anticorruption=2.0, boom=4.0, relief=1.5, lift=1.5, rapprochement=1.0, health=4.0, tech=5.0)
GOOD_EFFECT = dict(                # months, stress eased, wish to leave eased
    reform=(24, 0.03, 0.15), concession=(12, 0.02, 0.05), anticorruption=(24, 0.015, 0.05), boom=(18, 0.03, 0.2),
    relief=(24, 0.02, 0.1), health=(36, 0.015, 0.05), tech=(24, 0.01, 0.05), rapprochement=(12, 0.01, 0.0))
# GOOD_RELIEF: how much of the relief above people feel. 1.0: at full relief, ten years of the world with the UN on
# moved world happiness +0.17, near the real 2014-2024 change (+0.07, population-weighted, World Happiness Report);
# half relief (tried Dec 8, 2026) sent it down 0.33
GOOD_RELIEF = 1.0
# Technology (tech_month): how it spreads and what it does to people's lives. Not tested against real data yet.
#  - automation: each country's level of automation climbs every year, faster where people are richer; each step
#    takes some jobs (more where much of the work is in factories) and people find new work slowly (retraining)
#  - social platforms: how much of the country lives on social media follows internet use; heavy use spreads
#    irritation a little faster, and now and then a wave of rumours or a viral fight does more
#  - hacking: attacks on banks, power grids, hospitals, elections and governments, likelier in more connected
#    countries; a hit brings a few months of outages, losses and worry
# Tuned Dec 2026 against real figures:
#  - automation spreads fastest in industrialising middle-income countries and slows as it matures, as robot density
#    does (IFR World Robotics 2025: China +17% a year, Asia +11%, North America +4%, Western Europe +3%); and barely at
#    all where there is little industry yet (READY: from income)
#  - jobs: Acemoglu & Restrepo (2020): one more robot per thousand workers cuts the employment-to-population ratio by
#    about 0.2 points; at today's robot growth that is a few hundredths of a point of jobs a year in rich countries and
#    about a tenth or two in fast-automating ones, which AUTO_JOBS gives
#  - social media: 94% of internet users use it (DataReportal, Digital 2025), so its reach follows internet use, which
#    grows each year (growing about 4% a year worldwide, as social media did in 2024)
#  - hacking: about half a dozen attacks a year that disrupt a whole country's banks, power, hospitals, ports or
#    government (the CSIS list of significant incidents is far longer, but most are espionage or single companies)
TECH_RATE = dict(automation=0.04, rich_boost=0.0)         # automation level gained a year (0-1 scale), times (1 - level) and READY
AUTO_JOBS = 6.0             # points of unemployment a full step of automation (0 to 1) would take, before new jobs appear
AUTO_REHIRE = 1 / 36        # share of those out of work through automation who find new work each month (about 3 years)
SOCIAL_IRR = 0.12           # irritation added at full social-media use (heavier during a rumour wave)
TECH_PER_YEAR = dict(hack=6.0, platform=3.0, rumour=4.0, automation_wave=3.0)     # world totals a year (events)
SOCIAL_SHARE = 0.94          # share of internet users on social media (DataReportal, Digital 2025)
# which parts run (tech_test.py turns them off and on). Dec 2026 test, scored after five years: automation made the
# world more accurate and is on; social media's effect on moods didn't hold up and hacking made no difference, so both
# are off. Social media still happens as events (new platforms, rumour waves) and as posts in the conversations feed.
TECH_ON = dict(automation=True, social=True, social_effect=False, hack=False)
HACKS = [  # what is hit, what happens, months it lasts, stress, growth lost (points)
    ("banks", "a cyberattack takes down {the}'s biggest banks for days; cards and transfers stop working", 2, 0.05, 0.3),
    ("grid", "hackers cut power to millions in {the}; hospitals run on generators and water pumps stop", 2, 0.08, 0.4),
    ("hospitals", "ransomware locks hospital systems across {the}; operations are cancelled and records go dark", 3, 0.05, 0.1),
    ("election", "a hack of {the}'s election systems leaks voter files and shakes trust in the vote", 4, 0.04, 0.0),
    ("government", "a breach exposes the personal data of millions of people in {the}; scams follow for months", 3, 0.03, 0.1),
    ("ports", "a cyberattack shuts {the}'s main ports and shipping systems; shelves empty and prices jump", 2, 0.05, 0.5)]
PLATFORM_A = ["Wavelet", "Bloom", "Murmur", "Kettle", "Cairn", "Lantern"]   # the simulated world's own (invented) platforms
AUTO_WHAT = ["warehouses switch to robots and self-driving forklifts", "banks replace call centres with AI assistants",
             "car plants bring in a new generation of robot lines", "supermarkets move to self-checkout and automated stock rooms",
             "offices adopt AI that writes reports and handles billing", "ports automate their cranes and container yards",
             "farms switch to self-driving tractors and harvesting robots", "factories install AI-run quality control"]
# share of protest waves where the government gives in to the main demand (Mass Mobilization "accommodation")
CONCEDE = dict(dem=0.15, hyb=0.10, aut=0.06, mil=0.05)
REFORMS = [  # what it does, and a rough yearly cost to the government as % of GDP (0: a law that costs the budget little)
    ("health", "expands public health coverage to millions more people", 1.0), ("min_wage", "raises the minimum wage", 0.0),
    ("free_school", "makes school free through secondary", 0.8), ("parental_leave", "introduces paid parental leave", 0.3),
    ("pensions", "expands pensions for older people", 1.0), ("worker_rights", "passes new protections for workers", 0.0),
    ("housing", "launches a national affordable-housing program", 0.5), ("equal_pay", "guarantees equal pay for women and men", 0.0),
    ("child_benefits", "expands child benefits", 0.6), ("unions", "makes it easier for workers to form unions", 0.0),
    ("dv_law", "passes stronger laws against domestic violence", 0.05), ("school_meals", "expands free school meals", 0.2),
    ("unemp_support", "widens unemployment support", 0.4), ("job_training", "funds free job training for young people", 0.2),
    ("four_day", "moves to a four-day working week in the public sector and encourages it everywhere", 0.0),
    ("wealth_tax", "brings in a tax on the largest fortunes", 0.0), ("job_guarantee", "guarantees a public job to anyone who wants work", 1.5),
    ("childcare", "makes childcare free for every family", 0.5), ("decriminalize", "decriminalizes drug use, treating it as a health issue", 0.0),
    ("land_reform", "redistributes farmland from the largest estates to families who work the land", 0.2)]
# What each reform does beyond the news (which eases stress for two years, like all good news): a lasting change to the
# lever it really moves, using the levers that passed the accuracy tests where there is one. Each country passes each
# reform once; it builds up over two years (education over ten). Sizes are rough first settings, put in at the same
# half strength as every other variable (TRAJECTORY). Levers:
#   income: the income most people feel, % more   unemp: share of unemployment taken away   hours: working hours, in
#   standard units between countries   edu / wealth: the education and wealth drivers, in standard units   gini: points
#   off inequality   dens: crowding   hale: years of healthy life   stress: everyday stress (negative is less)
REFORM_FX = dict(
    health=dict(hale=1.0, stress=-0.01), min_wage=dict(income=1.5),   # was 1.0; Dec 19, 2026: direct evidence (Germany 2015: +0.15 points for those covered, Gulal & Ayaita 2020) is about +0.008 to +0.017 for a whole country
    free_school=dict(edu=0.3), parental_leave=dict(stress=-0.01),
    pensions=dict(income=2.0), worker_rights=dict(stress=-0.01), housing=dict(dens=-0.05, stress=-0.01), equal_pay=dict(income=0.5),
    child_benefits=dict(income=1.5), unions=dict(wealth=-0.1), dv_law=dict(stress=-0.01), school_meals=dict(income=0.5),
    unemp_support=dict(stress=-0.015), job_training=dict(edu=0.1, unemp=0.05), four_day=dict(hours=-0.5),
    wealth_tax=dict(wealth=-0.3), job_guarantee=dict(unemp=0.5), childcare=dict(income=1.0, stress=-0.01),
    decriminalize=dict(stress=-0.005), land_reform=dict(gini=2.0))
REFORM_SLOW = {"edu"}
# A delayed answer to hard times (reform_test.py and reform_followup.py, Dec 2026, OECD social spending and the World
# Happiness Report): social spending rises about two years after people were unhappier than their own usual level.
# REFORM_GRIEF: how much likelier a reform is per point a country's happiness was below its usual level two years ago
# (x e^(GRIEF x dip)). 0 until the reform timing test (reform_timing_test.py) shows it helps.
REFORM_GRIEF = 0.0                      # levers that take ten years to build up (the others: two)
# places that aren't sovereign countries can't pass national laws of their own (reforms, a basic income)
TERRITORIES = {"ABW", "BMU", "CYM", "FRO", "GUF", "PYF", "GRL", "GLP", "GUM", "GGY", "HKG", "JEY", "MAC", "IMN", "MTQ", "MYT",
               "NCL", "PRI", "REU", "ESH", "PSE", "SCG"}
# Government money (world/debt.json, IMF World Economic Outlook). A reform is affordable when the budget can carry its cost
# (the deficit stays within 3% of GDP and debt under the country's limit): then it's paid for with taxes. If not, it's
# paid for with new borrowing, which adds to the deficit and the debt. Deficits drift back toward the country's own usual
# balance, recessions and wars widen them, and debt grows with deficits and shrinks as the economy (and prices) grow.
# Debt far above the limit risks a debt crisis: a bailout, spending cuts (people feel them) and part of the debt written off.
FISCAL = dict(max_deficit=3.0, back=0.02, unfunded_fade=0.005, cyc=0.4, war=2.0, crisis=1.5, haircut=0.15, cuts=3.0, austerity=24)
def debt_limit(n):
    gdp = n["stats"].get("gdp") or 3000
    return 90.0 if gdp > 25000 else 60.0 if gdp > 4000 else 50.0
HEALTH = ["a national vaccination campaign reaches millions of children", "new clinics bring primary care to rural areas",
          "a malaria and clean-water drive cuts child deaths", "medicines are made free for chronic illness"]
TECH = ["mobile banking reaches most adults", "the power grid reaches millions of homes for the first time",
        "cheap broadband reaches small towns", "solar power brings electricity to remote villages"]
ECON["food_glut"] = 0.2           # a few good world harvests a decade
# Attention (a game rule, not fitted to data): the computing power volunteers give a country this month stands for the
# world's attention to it. The finer the level its regions were simulated at (Low 0 ... Ultra 1), the more likely
# the international community reacts to a crisis there: aid that eases hardship for a year, and mediators who
# make a ceasefire more likely. Which regions get the finer levels first is random each month.
# The spotlight: each volunteer device that worked on the world this month shines one spotlight on a country
# rated 7.5 or below (nearly everywhere: there's always something to fix), picked at random. A country in the
# spotlight very likely draws international help (aid, and mediators if there's fighting); one out of it rarely
# does. So more volunteers online means more of the world gets help.
SPOT = dict(per_device=1, max=12, aid=0.6, base=0.01, watch=7.5)   # watch: the spotlight looks at any country rated 7.5 or below
AID_M = SPOT["aid"]
AID_MONTHS = 12             # help lasts a year (aid, and mediators' talks)
AID_RELIEF = dict(stress=0.20, leave=1.0, stab=0.05)
# Spotlight programs (Dec 8, 2026): on top of the aid, a spotlit country gets one real program, picked by what it needs
# most (spotlight_program): election observers before a vote in a mixed regime, debt relief past its debt limit,
# mental-health care where people are most stressed, cash transfers where poverty is deep, and otherwise philanthropy
# (foundations' health programs). Sizes are national: a program reaches part of a country, so its effect on the whole is
# a share of what the trials found for the people reached. Effects use the reform levers (see REFORM_FX), at
# TRAJECTORY strength, for as long as the program runs.
#  cash:        GiveDirectly-style transfers to the poorest fifth, about 1% of GDP: recipients' well-being +0.2 standard
#               deviations (Haushofer & Shapiro 2016; Egger et al. 2022, village-wide +0.09): income most people feel
#               +2%, inequality -0.5 points, a little less stress. Two years.
#  mental:      community talk therapy by trained lay counsellors (Friendship Bench, StrongMinds), depression down by
#               about half for those treated (Chibanda et al. 2016), reaching a few percent of adults: small national
#               stress relief. Three years.
#  observers:   international observers at the next election: observed polling stations showed less fraud (Hyde 2007,
#               about 6 points less for the incumbent): in a mixed regime the opposition's chance doubles (from a quarter
#               of a fair race's to half). Until the vote.
#  debt:        relief like the HIPC initiative: debt cut by 30%, and the freed money goes to services (poverty-reducing
#               spending rose about 2 points of GDP under HIPC): less stress for two years.
#  philanthropy: foundations' vaccination and disease programs (Gavi, the Global Fund): healthier lives, +0.3 years of
#               healthy life while it runs. Three years.
PROGRAMS = dict(
    cash=dict(months=24, fx=dict(income=2.0, gini=0.5, stress=-0.005)),
    mental=dict(months=36, fx=dict(stress=-0.01)),
    observers=dict(months=72, fx={}),
    debt=dict(months=24, fx=dict(stress=-0.01), cut=0.3),
    philanthropy=dict(months=36, fx=dict(hale=0.3)))      # no stress cut: with one it came out twice the research size (program_size_test.py, Dec 19, 2026)
# The United Nations (un_month): one body acting on the world's crises, on rules taken from how the real one works.
#  - Humanitarian appeals (OCHA, WFP, UNHCR): every country in serious need gets an appeal, a year at a time, the
#    neediest first, at most UN["appeals"] at once (about 40 in recent years); appeals are only about half funded
#    (OCHA, 2019-2024), so the relief is half of full aid. Refugee hosts with an appeal feel half the strain.
#  - Envoys: the Secretary-General names special envoys to wars; talks make a ceasefire likelier (as mediation).
#  - Peacekeeping: the Security Council sends missions to conflicts and to countries just out of one, about one new
#    mission a year at most, never more than UN["missions"] at once (11 today). A permanent member blocks any mission
#    against itself or a close ally (the veto). With peacekeepers, a war ends about twice as fast and a new one is
#    about 60% less likely to start (Fortna 2008; Hultman, Kathman & Shannon 2014). Missions run for years.
#  - A nuclear strike: an emergency session of the Security Council and the General Assembly, envoys to both sides.
# Dec 8, 2026, war test (war_test.py: 13 simulated years against the real UCDP record 2012-2024, two seeds): wars came
# closest to the real pace without the UN's envoys and peacekeepers, but they stay on by the project's choice.
UN = dict(appeals=40, funded=0.5, need=1.0, missions=11, missions_per_year=1.0, envoys_per_year=0.4,
          pk_end=2.0, pk_onset=0.4, pk_stress=0.03, pk_months=(60, 180),
          spot_envoys_per_year=6.0, spot_pk=3.0)
# The spotlight speeds the UN up (Dec 8, 2026, the project's choice; a game rule like the spotlight itself): a spotlit
# country in need gets its appeal first, even when the UN's appeals are full; a spotlit war gets an envoy within about
# two months (6 a year instead of 0.4); and the Security Council is three times likelier to pick a spotlit country for
# a peacekeeping mission.
UN_P5 = {"USA", "RUS", "CHN", "GBR", "FRA"}
UN_SHIELD = dict(USA={"ISR"}, RUS={"SYR", "BLR"}, CHN={"PRK", "MMR", "PAK"})   # close allies a permanent member shields
MEDIATION = 3.0              # a mediated conflict is this many times likelier to end each month
GOV_LABEL = dict(dem="Democracy", hyb="Mixed regime", aut="Autocracy", mil="Military rule")

# the head of government's title: parliamentary systems have prime ministers, presidential ones presidents
PM = set("GBR CAN AUS NZL IND JPN ITA ESP NLD BEL SWE NOR DNK FIN IRL GRC PRT CZE SVK HUN POL ISR PAK BGD THA MYS SGP NPL "
         "LKA EST LVA LTU SVN HRV BGR ROU SRB MNE MKD ALB ISL LUX MLT JAM TTO BRB BHS PNG FJI SLB VUT KHM ARM GEO MNG".split())
CHANCELLOR = {"DEU", "AUT"}
MONARCH = dict(SAU="King", JOR="King", MAR="King", BHR="King", SWZ="King", OMN="Sultan", BRN="Sultan", QAT="Emir", KWT="Emir")
PARTY_SETS = {
    "USA": ["the Democrats", "the Republicans"],
    "GBR": ["Labour", "the Conservatives", "the Liberal Democrats"],
    "Europe": ["the Social Democrats", "the Conservatives", "the Liberals", "the Greens", "the Nationalists"],
    "Americas": ["the Liberals", "the Conservatives", "the Socialists", "the Centrists"],
    "Oceania": ["Labour", "the Conservatives", "the Greens"],
    "*": ["the Social Democrats", "the Conservatives", "the Liberals", "the Nationalists"],
}


THE = ("United", "Republic", "Democratic Republic", "Czech Republic", "Central African Republic", "Dominican Republic",
       "Netherlands", "Philippines", "Bahamas", "Gambia", "Maldives", "Marshall Islands", "Solomon Islands", "Comoros",
       "Seychelles", "Vatican", "Cayman Islands", "Falkland Islands", "Faroe Islands", "British Virgin Islands",
       "United States Virgin Islands", "Northern Mariana Islands", "Cook Islands", "Turks and Caicos Islands")


def the(name):
    return ("the " + name) if name.startswith(THE) else name


def office(code, region, gov):
    if code == "CHE":
        return "President of the Confederation"
    if code in MONARCH:
        return MONARCH[code]
    if code in CHANCELLOR:
        return "Chancellor"
    if code in PM or (gov == "dem" and region in ("Europe", "Oceania")):
        return "Prime Minister"
    return "President"


def party_set(code, region, gov, r):
    if gov == "aut":
        return ["the ruling party"]
    if gov == "hyb":
        return ["the ruling party", "the opposition alliance"]
    base = PARTY_SETS.get(code) or PARTY_SETS.get(region) or PARTY_SETS["*"]
    return base[:] if code in PARTY_SETS else r.sample(base, k=min(len(base), r.choice([2, 3, 3, 4])))


def cap(s):
    return s[:1].upper() + s[1:]


def monthly(p_year):
    return 1 - (1 - min(0.95, p_year)) ** (1 / 12)


def this_month(rnd, per_year):
    """How many times something that happens per_year times a year (on average) happens this month. monthly() is for
    a yearly chance below 1; a rate above 1 a year needs a count (Dec 2026: sanctions and export bans were capped near
    once a year by monthly())."""
    k, x, lim = 0, rnd.random(), math.exp(-per_year / 12)
    while x > lim:
        k += 1; x *= rnd.random()
    return k


class World:
    def __init__(self, engine_dir, target_agents=1_200_000, seed=1, month_secs=120):
        self.lock = threading.RLock()
        self.born = time.time()               # when this coordinator started (see adopt)
        self.month_secs = month_secs          # the world's pace: at least this long between months
        self.opened = 0.0
        self.engine_dir = engine_dir
        os.makedirs(STATE_DIR, exist_ok=True)
        self.path = os.path.join(STATE_DIR, "world.json")
        self.jobs = {}                     # shard index -> dict(status, worker, at, result)
        self.counties = self.load_counties()
        self.regions, self.oecd_regions = self.load_regions()
        self.towns = self.load_local()
        self.drivers = self.load_drivers()
        try:
            self.county_edu = json.load(open(wfile("us_county_edu.json"), encoding="utf-8"))["counties"]
            print(f"US county education and inequality: {len(self.county_edu)} counties", flush=True)
        except (OSError, ValueError, KeyError):
            self.county_edu = {}
        if os.path.exists(self.path):
            self.w = json.load(open(self.path, encoding="utf-8"))
            if "layers" not in self.w:
                self.build_layers(self.w)
                self.save()
            if not self.w.get("pop_fix_1"):
                self.repair_population()
                self.save()
            if not self.w.get("conflict_levels"):
                self.set_conflict_levels()
                self.save()
            self.fill_conflict_detail()
            if not self.w.get("growth_rule"):
                gone = max(0, self.w["epoch"] - self.w.get("warmup", 0))
                self.load_trade()                              # each country's usual growth, from its own real figures
                self.grow(months=gone, usual=True)          # a world from before this rule catches up its years at the usual pace
                self.w["growth_rule"] = self.w["epoch"]
                print(f"Growth: {gone} months of growth caught up for every country", flush=True)
                self.save()
            if not self.w.get("warmup") and not self.w.get("scale_fix") and any(n.get("last") for n in self.w["nations"].values()):
                self.w["scale_fix"] = self.w["epoch"]      # a running world from before 1.6: its happiness scale is set once, now, and kept
                self.fit_happiness()
                self.save()
            if self.w.get("version") == "2.5.3":
                self.w["version"] = "1.5.3"        # renumbered: the first long run was the unofficial test version
                self.save()
            if self.regions and not self.w.get("region_cap"):
                self.w.pop("gdl_regions", None)    # rebuilt below with the biggest regions split under the worker's limit
                self.w["region_cap"] = REGION_CAP
            if self.towns and not self.w.get("town_layer"):
                self.w.pop("gdl_regions", None)    # the finest level now runs town by town (see TOWNS below): rebuilt
                self.w["town_layer"] = time.strftime("%Y-%m-%d")
            if (self.counties and not self.w.get("county_regions")) or (self.regions and not self.w.get("gdl_regions")):
                self.build_layers(self.w)          # the US splits into counties at the finer levels; those pieces start fresh
                self.w["detail"] = {}
                self.save()
        else:
            self.w = self.create(target_agents, seed)
            self.save()
        self.theta = self.load_theta()
        self.load_trade()
        try:
            self.mig_vars = json.load(open(wfile("migration_vars.json")))
        except (OSError, ValueError):
            self.mig_vars = {}
        try:
            hv = json.load(open(wfile("happiness_vars.json")))
            self.hard = {c: sum(b * hv.get(k, {}).get(c, 0.0) for k, b in HAPPY_PUSH.items()) for c in self.w["nations"]}
            self.hv_le = hv.get("life_expectancy", {})
            self.hv_hours = hv.get("working_hours", {})
        except (OSError, ValueError):
            self.hard = {}
        self.open_epoch()
        self.opened = 0.0                     # after a restart, carry on right away

    # ------------------------------------------------------------------ setup
    def work_share(self, code, young, unemp, old=None):
        """Share of everyone who works (the places model): the World Bank's employment-to-population ratio for people
        15 and over (world/employment.json, update_employment.bat), times the share who are 15 and over, and moving with
        the country's own unemployment after day one. Without the figure: 60% of those 15+ who aren't unemployed."""
        if not hasattr(self, "_emp"):
            try:
                self._emp = {k: v[0] for k, v in json.load(open(wfile("employment.json")))["ratio"].items()}
            except (OSError, ValueError, KeyError):
                self._emp = {}
            self._emp_u0 = {}
        u = max(0.0, min(60.0, float(unemp if unemp is not None else 6.0)))
        u0 = self._emp_u0.setdefault(code, u)
        ratio = self._emp.get(code)
        ratio = (ratio if ratio is not None else 60.0 * (1 - u0 / 100)) * (1 - u / 100) / max(0.4, 1 - u0 / 100)
        adults = min(98.0, float(young if young is not None else 64.0) + float(old if old is not None else 9.0))
        return round(max(0.05, min(0.8, ratio / 100 * adults / 100)), 4)

    # Towns. At the finest level of detail every country but the US (which runs county by county) runs town by town:
    # its people are shared over its towns of 5,000+ by population (nearby small towns grouped until a group is big
    # enough to simulate), with the countryside as groups of its own. A town's conditions are its region's (Global
    # Data Lab, where the town's region is known), moved by how rich the town is against the other towns of that
    # region: GDP per person of its district (Kummu et al. 2025) and, in low- and middle-income countries, Meta's
    # Relative Wealth Index of its 2.4 km neighbourhoods. From world/local.json (world/local_data.py) and
    # world/town_gdl.json (each town's region). Real data sets where each town starts; nothing checks it afterwards.
    def load_drivers(self):
        """Education, wealth and exclusion z-scores by country (see DRIVERS); empty if world/drivers.json is missing."""
        try:
            D = json.load(open(wfile("drivers.json"), encoding="utf-8"))["countries"]
        except (OSError, ValueError, KeyError):
            return {}
        def z(key):
            vals = {c: v[key] for c, v in D.items() if v.get(key) is not None}
            if len(vals) < 10:
                return {}
            m = sum(vals.values()) / len(vals)
            sd = (sum((x - m) ** 2 for x in vals.values()) / len(vals)) ** 0.5 or 1.0
            return {c: (x - m) / sd for c, x in vals.items()}
        out = dict(edu=z("lays"), wealth=z("top10_wealth"), excl=z("excluded"))
        print(f"Drivers: education {len(out['edu'])}, wealth {len(out['wealth'])}, exclusion {len(out['excl'])} countries", flush=True)
        return out

    def dip(self, n):
        """How far below its own usual level a country's happiness was two years ago (0 if above, or not yet known)."""
        hh, u = n.get("hh") or [], n.get("happy_usual")
        return max(0.0, u - hh[0]) if u is not None and len(hh) >= 25 else 0.0

    def reform_fx(self, n):
        """The lasting effects of the reforms a country has passed (see REFORM_FX), built up over time."""
        out = {}
        e = self.w["epoch"]
        for key, since in (n.get("reforms") or {}).items():
            for lever, v in REFORM_FX.get(key, {}).items():
                ramp = min(1.0, max(0.0, (e - since) / (120 if lever in REFORM_SLOW else 24)))
                out[lever] = out.get(lever, 0.0) + v * ramp
        pg = n.get("program")                          # a spotlight program while it runs (see PROGRAMS)
        if pg and pg.get("months", 0) > 0:
            for lever, v in PROGRAMS[pg["kind"]]["fx"].items():
                out[lever] = out.get(lever, 0.0) + v
        if FUTURE["on"]:                               # developments (see PROJECT_FX, ERA_FX)
            pf = {}
            for p in self.w.get("projects") or []:
                if p["code"] != n["code"] or p["state"] != 1:
                    continue
                if p["kind"] == "seawall" and (self.w.get("sea") or 0) < 0.3:
                    continue
                ramp = min(1.0, max(0.0, (e - p["open"]) / 24))
                for lever, v in PROJECT_FX.get(p["kind"], {}).items():
                    pf[lever] = pf.get(lever, 0.0) + v * ramp
            pf["income"] = min(3.0, pf.get("income", 0.0)); pf["stress"] = max(-0.03, pf.get("stress", 0.0))
            for k, since in enumerate(n.get("era_since") or []):
                ramp = min(1.0, max(0.0, (e - since) / 120))
                for lever, v in ERA_FX[k].items():
                    pf[lever] = pf.get(lever, 0.0) + v * ramp
            for lever, v in pf.items():
                if v:
                    out[lever] = out.get(lever, 0.0) + v
        return out

    def build_boost(self, n):
        """Growth from projects being built in a country this year (see PROJECT_COST, BUILD_MULT), in points."""
        if not FUTURE["on"]:
            return 0.0
        g = 0.0
        for p in self.w.get("projects") or []:
            if p["code"] == n["code"] and p["state"] == 0:
                years = max(1.0, (p["open"] - p["start"]) / 12)
                g += BUILD_MULT * PROJECT_COST.get(p["kind"], 0.5) / years
        return min(1.5, g)

    def spotlight_program(self, n, e, say):
        """What a spotlit country needs most, from the five programs (see PROGRAMS)."""
        f = n.get("fiscal") or {}
        if n["gov"] == "hyb" and n.get("next_election") is not None and 0 <= n["next_election"] - e <= 12:
            kind = "observers"
        elif f.get("debt", 0) > debt_limit(n) and (n["stats"].get("gdp") or 0) < 25000:   # relief is for poorer countries, as HIPC
            kind = "debt"
        elif n["last"].get("stress", 0) > 0.6:
            kind = "mental"
        elif n["feat"].get("pov", 0) > 0.3:
            kind = "cash"
        else:
            kind = "philanthropy"
        P = PROGRAMS[kind]
        n["program"] = dict(kind=kind, months=P["months"] if kind != "observers" else max(1, n["next_election"] - e + 1), since=e)
        if kind == "debt" and f:
            f["debt"] = round(f["debt"] * (1 - P["cut"]), 1)
        say(n, "AID", {
            "observers": f"With the world watching, international observers deploy to {the(n['name'])} ahead of its election.",
            "debt": f"With the world watching, lenders cut {the(n['name'])}'s debt by nearly a third; the money goes to schools and clinics.",
            "mental": f"With the world watching, a program trains thousands of community counsellors in {the(n['name'])} to help people with depression and stress.",
            "cash": f"With the world watching, a cash-transfer program sends money directly to the poorest families in {the(n['name'])}.",
            "philanthropy": f"With the world watching, foundations fund vaccination and disease-control campaigns across {the(n['name'])}."}[kind])

    def drive(self, c, f):
        """A country's conditions with education and wealth laid on (see DRIVERS)."""
        Z = getattr(self, "drivers", None) or dict(wealth={}, edu={}, excl={})
        f = dict(f)
        clip = lambda v, lo, hi: max(lo, min(hi, v))
        rf = self.reform_fx(self.w["nations"][c]) if c in self.w["nations"] else {}
        if rf.get("edu"):                              # reforms: schooling raises education, a wealth tax or unions spread wealth
            f["pov"] = clip(f["pov"] - DRIVERS["edu"] * rf["edu"], -1.0, 1.0)
        if rf.get("wealth"):
            f["ineq"] = clip(f["ineq"] + DRIVERS["wealth"] * rf["wealth"], -2.0, 3.0)
        if c in Z["wealth"]:
            f["ineq"] = clip((1 - DRIVERS["wealth"]) * f["ineq"] + DRIVERS["wealth"] * clip(Z["wealth"][c], -1.0, 1.5), -2.0, 3.0)
        if c in Z["edu"]:
            f["pov"] = clip(f["pov"] - DRIVERS["edu"] * Z["edu"][c], -1.0, 1.0)
        return f

    def load_local(self):
        try:
            d = json.load(open(wfile("local.json"), encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        try:
            gdl = json.load(open(wfile("town_gdl.json"), encoding="utf-8"))["codes"]
        except (OSError, ValueError, KeyError):
            gdl = []
        T = {}
        self.town_pts = {}
        for i, t in enumerate(d.get("towns", [])):
            name, lat, lon, pop, iso, gdp, rwi = t[:7]
            if not iso or iso == COUNTY_NATION or not pop:
                continue
            g = gdl[i] if i < len(gdl) and gdl[i] and gdl[i][:3] == iso else None
            T.setdefault(iso, []).append(dict(i=i, lat=lat, lon=lon, pop=pop, gdp=gdp, rwi=rwi, gdl=g))
            self.town_pts[i] = (lat, lon)
        self.local_spread(T)
        print(f"Towns: {sum(len(v) for v in T.values()):,} in {len(T)} countries, for the finest level of detail "
              f"({sum(1 for v in T.values() for t in v if t['gdp'])} with district GDP, {sum(1 for v in T.values() for t in v if t['rwi'] is not None)} with neighbourhood wealth)", flush=True)
        return T

    def local_spread(self, T):
        """Local inequality (see LOCAL): how unequal each province's towns are (district GDP: the spread of log GDP per
        person, by population), as a z-score against the country's other provinces; and how unequal each town's own
        neighbourhoods are (the spread of Meta's wealth index within about 5 km), kept on the town."""
        sp, natw = {}, {}
        for c, towns in T.items():
            by = {}
            for t in towns:
                if t["gdl"] and t["gdp"]:
                    by.setdefault(t["gdl"], []).append((math.log(t["gdp"]), t["pop"]))
            for g, v in by.items():
                if len(v) >= 3:
                    w = sum(b for _, b in v); m = sum(a * b for a, b in v) / w
                    sp[g] = ((sum(b * (a - m) ** 2 for a, b in v) / w) ** 0.5, w, c)
        for g, (x, w, c) in sp.items():
            a = natw.setdefault(c, [0.0, 0.0]); a[0] += x * w; a[1] += w
        diffs = {g: x - natw[c][0] / natw[c][1] for g, (x, w, c) in sp.items()}
        sd = (sum(d * d for d in diffs.values()) / max(1, len(diffs))) ** 0.5 or 1.0
        self.spread_z = {g: max(-2.0, min(2.0, d / sd)) for g, d in diffs.items()}
        # neighbourhoods: the wealth index's spread around each town (0.05° cells, the 3 x 3 around it)
        self._rwi_sd_sd = None
        try:
            import numpy as np
            d = np.load(os.path.join(HERE, "world", "local_cache", "rwi_cells.npz"))
            la, lo, v = d["lat"].astype(np.float64), d["lon"].astype(np.float64), d["rwi"].astype(np.float64)
            S = 20
            key = (np.floor(la * S).astype(np.int64) + 90 * S) * (360 * S) + (np.floor(lo * S).astype(np.int64) + 180 * S)
            o = np.argsort(key); key, v = key[o], v[o]
            uk, st = np.unique(key, return_index=True)
            s1 = np.add.reduceat(v, st); s2 = np.add.reduceat(v * v, st); n = np.diff(np.append(st, len(v)))
            cell = dict(zip(uk.tolist(), zip(s1.tolist(), s2.tolist(), n.tolist())))
            vals = []
            for towns in T.values():
                for t in towns:
                    if t["rwi"] is None:
                        continue
                    r0, c0 = int(math.floor(t["lat"] * S)) + 90 * S, int(math.floor(t["lon"] * S)) + 180 * S
                    a = b = k = 0.0
                    for dr in (-1, 0, 1):
                        for dc in (-1, 0, 1):
                            h = cell.get((r0 + dr) * (360 * S) + (c0 + dc))
                            if h:
                                a += h[0]; b += h[1]; k += h[2]
                    if k >= 4:
                        t["rwi_sd"] = max(0.0, b / k - (a / k) ** 2) ** 0.5
                        vals.append(t["rwi_sd"])
            if vals:
                m = sum(vals) / len(vals)
                self._rwi_sd_sd = (sum((x - m) ** 2 for x in vals) / len(vals)) ** 0.5 or None
            print(f"Local inequality: {len(self.spread_z)} provinces from their towns, {len(vals)} towns from their neighbourhoods", flush=True)
        except Exception as e:
            print(f"Local inequality: provinces only ({e})", flush=True)

    def town_groups(self, c, total, min_agents):
        """A country's simulated people at one level, shared over its towns by population (towns of the same region
        next to each other in a space-filling order, grouped until min_agents) and the countryside.
        Returns [(None, agents, dict(gdl=[...], towns=[...], rural=bool))]."""
        n = self.w["nations"][c] if hasattr(self, "w") else None
        Ts = self.towns[c]
        tp = sum(t["pop"] for t in Ts)
        npop = max(tp, (n or {}).get("pop") or tp)
        share = min(0.92, tp / npop)
        def morton(t):
            x, y = int((t["lon"] + 180) * 20), int((t["lat"] + 90) * 20)
            k = 0
            for b in range(14):
                k |= ((x >> b) & 1) << (2 * b) | ((y >> b) & 1) << (2 * b + 1)
            return k
        out, cur, acc, prev = [], [], 0.0, None
        for t in sorted(Ts, key=lambda t: (t["gdl"] or "", morton(t))):
            if cur and t["gdl"] != prev and acc >= min_agents / 2:
                out.append((cur, acc)); cur, acc = [], 0.0
            cur.append(t); acc += total * share * t["pop"] / tp; prev = t["gdl"]
            if acc >= min_agents:
                out.append((cur, acc)); cur, acc = [], 0.0
        if cur:
            if out and acc < min_agents / 2:
                out[-1] = (out[-1][0] + cur, out[-1][1] + acc)
            else:
                out.append((cur, acc))
        groups = [(None, max(50, int(round(a))), dict(gdl=sorted({t["gdl"] for t in ts if t["gdl"]}), towns=[t["i"] for t in ts], rural=False))
                  for ts, a in out]
        rural = total * (1 - share)
        if rural >= 50:
            groups.append((None, int(round(rural)), dict(gdl=[], towns=[], rural=True)))
        return groups

    def town_feat(self, k, code):
        """A group of towns' conditions (see Towns above)."""
        c = code.split("#")[0]
        x = (self.w.get("town_regions") or {}).get(str(k), {}).get(code) or {}
        gdl = (self.w.get("gdl_regions") or {}).get(str(k), {}).get(code) or []
        base = self.gdl_feat(c, gdl) if gdl and c in (self.regions or {}) else dict(self.w["nations"][c]["feat"])
        clip = lambda v, lo, hi: max(lo, min(hi, v))
        if x.get("rural"):
            return dict(base, dens=round(clip(base["dens"] - 0.3, -1.0, 1.0), 4))
        by = {t["i"]: t for t in self.towns.get(c, [])}
        ts = [by[i] for i in x.get("towns", []) if i in by]
        if not ts:
            return base
        # the towns this group is compared with: the same region's (or the whole country's, where regions aren't known)
        peers = [t for t in self.towns[c] if (t["gdl"] in gdl)] if gdl else self.towns[c]
        def gmean(rows, f):
            v = [(math.log(r[f]), r["pop"]) for r in rows if r.get(f)]
            return math.exp(sum(a * w for a, w in v) / sum(w for _, w in v)) if v else None
        def mean(rows, f):
            v = [(r[f], r["pop"]) for r in rows if r.get(f) is not None]
            return sum(a * w for a, w in v) / sum(w for _, w in v) if v else None
        pov = base["pov"]
        g, gp = gmean(ts, "gdp"), gmean(peers, "gdp")
        if g and gp:
            pov += (math.log(gp) - math.log(g)) / 2.0           # the same rule as a region against its country
        r, rp = mean(ts, "rwi"), mean(peers, "rwi")
        if r is not None and rp is not None:
            pov -= 0.15 * (r - rp)                              # richer neighbourhoods than the region's other towns
        size = sum(t["pop"] for t in ts) / len(ts)
        dens = base["dens"] + 0.12 * math.log10(max(5000, size) / 1e5)
        ineq = base["ineq"]
        s, sp = mean(ts, "rwi_sd"), mean(peers, "rwi_sd")
        if s is not None and sp is not None and self._rwi_sd_sd:        # neighbourhoods more unequal than the region's other towns'
            ineq += LOCAL["spread"] * clip((s - sp) / self._rwi_sd_sd, -2.0, 2.0)
        return dict(base, pov=round(clip(pov, -1.0, 1.0), 4), dens=round(clip(dens, -1.0, 1.0), 4), ineq=round(clip(ineq, -1.0, 2.0), 4))

    def town_public(self):
        """Each town's simulated happiness, from the finest level that ran it (the globe colours towns by it)."""
        with self.lock:
            f = self.scale_now()
            pts = []
            for c, res in (self.w.get("region_results") or {}).items():
                for r in res["regions"].values():
                    if not r.get("towns"):
                        continue
                    h = round(r["happy"], 2) if SHOW_RAW else round(max(0.0, min(10.0, f["a"] + f["b"] * r["happy"])), 2)
                    for i in r["towns"]:
                        p = self.town_pts.get(i)
                        if p:
                            pts.append([round(p[0], 3), round(p[1], 3), h])
            return dict(date=self.date(), pts=pts,
                        source="Simulated, town by town; starting conditions from district GDP (Kummu et al. 2025), Meta's Relative Wealth Index and the Global Data Lab")

    def load_counties(self):
        """US county figures (world/us_counties_cdc.json); fetched once if missing (needs internet)."""
        path = wfile("us_counties_cdc.json")
        if not os.path.exists(path):
            try:
                sys.path.insert(0, os.path.join(HERE, "world"))
                import us_counties_data
                us_counties_data.main()
            except Exception as e:
                print(f"No US county data ({e}): the US runs as one country at every level.", flush=True)
                return {}
        try:
            C = json.load(open(path, encoding="utf-8"))["counties"]
        except (OSError, ValueError, KeyError):
            return {}
        C = {f: c for f, c in C.items() if c.get("pop", 0) > 0 and "pov150" in c and "unemp" in c}
        print(f"US counties: {len(C)} with figures, for the finer levels of detail", flush=True)
        return C

    def load_regions(self):
        """Regions of every country (world/regions.json); fetched once if missing (needs internet)."""
        path = wfile("regions.json")
        if not os.path.exists(path):
            try:
                sys.path.insert(0, os.path.join(HERE, "world"))
                import regions_data
                regions_data.main()
            except BaseException as e:
                print(f"No regional data ({e}): countries run whole at every level.", flush=True)
                return {}, []
        try:
            d = json.load(open(path, encoding="utf-8"))
        except (OSError, ValueError):
            return {}, []
        R = {}
        for r in d.get("gdl", []):
            if r.get("gni") and r.get("pop") and r["iso3"] != COUNTY_NATION:
                R.setdefault(r["iso3"], []).append(r)
        R = {c: sorted(v, key=lambda r: r["code"]) for c, v in R.items() if len(v) >= 2}
        print(f"Regions: {sum(len(v) for v in R.values())} in {len(R)} countries, for the finer levels of detail; "
              f"{sum(1 for r in d.get('oecd', []) if r.get('life_sat') is not None)} OECD regions to check against", flush=True)
        return R, d.get("oecd", [])

    def reload_oecd(self):
        """The OECD check can arrive after a restart (world/regions.json re-downloaded): pick it up when the file changes."""
        path = wfile("regions.json")
        try:
            m = os.path.getmtime(path)
        except OSError:
            return
        if getattr(self, "_oecd_mtime", None) == m:
            return
        self._oecd_mtime = m
        try:
            self.oecd_regions = json.load(open(path, encoding="utf-8")).get("oecd", []) or self.oecd_regions
        except (OSError, ValueError):
            pass

    def fill_conflict_detail(self):
        """Conflicts the world started with get who's fighting from world/today.json (re-read each start, so a
        fresher download adds the armed groups); any other conflict without it is taken as fighting at home."""
        try:
            today = json.load(open(wfile("today.json"), encoding="utf-8")).get("conflicts", {})
        except (OSError, ValueError):
            today = {}
        N = self.w["nations"]
        for c, n in N.items():
            if not n.get("conflict"):
                continue
            if c in today and (n.get("conflict_since") or 0) <= 0:
                n.update(conflict_detail(today[c], N))
            elif "conflict_civil" not in n:
                n.update(conflict_civil=True, conflict_with=[], conflict_groups=[])

    @staticmethod
    def cap_groups(c, groups, cap):
        """A region bigger than one worker job may hold (world_kernel: 500,000 people a region) is split into equal
        parts that share its conditions; codes are numbered again so each stays short."""
        out = []
        for _, a, x in groups:
            k = max(1, math.ceil(a / cap))
            for j in range(k):
                out.append((a // k + (1 if j < a % k else 0), x))
        return [(f"{c}#{i}", a, x) for i, (a, x) in enumerate(out)]

    def region_groups(self, c, total, min_agents):
        """A country's simulated people at one level, shared over its regions by population; a region too small for
        min_agents joins the next one. Returns [(code, agents, [GDL codes])]."""
        rs = self.regions[c]
        pop = sum(r["pop"] for r in rs) or 1
        out, cur, acc = [], [], 0.0
        for r in rs:
            cur.append(r["code"]); acc += total * r["pop"] / pop
            if acc >= min_agents:
                out.append((cur, acc)); cur, acc = [], 0.0
        if cur:
            if out:
                out[-1] = (out[-1][0] + cur, out[-1][1] + acc)
            else:
                out.append((cur, acc))
        return [(f"{c}#{i}", max(50, int(round(a))), codes) for i, (codes, a) in enumerate(out)]

    def gdl_feat(self, c, codes):
        """A group of regions' conditions: the country's own, moved by how far its income is from the country's."""
        n = self.w["nations"][c]
        base = dict(n["feat"])
        rs = {r["code"]: r for r in self.regions.get(c, [])}
        pop = sum(r["pop"] for r in rs.values())
        nat_gni = math.exp(sum(math.log(r["gni"]) * r["pop"] for r in rs.values()) / pop)
        g = [rs[k] for k in codes if k in rs]
        w = sum(r["pop"] for r in g) or 1
        gni = math.exp(sum(math.log(r["gni"]) * r["pop"] for r in g) / w)
        pov = base["pov"] + (math.log(nat_gni) - math.log(gni)) / 2.0
        sch = [(r["school"], r["pop"]) for r in rs.values() if r.get("school")]
        sg = [(r["school"], r["pop"]) for r in g if r.get("school")]
        if sch and sg:                                 # schooling against the country's (see LOCAL)
            nat_s = sum(a * b for a, b in sch) / sum(b for _, b in sch)
            reg_s = sum(a * b for a, b in sg) / sum(b for _, b in sg)
            pov -= DRIVERS["edu"] * max(-2.0, min(2.0, (reg_s - nat_s) / LOCAL["edu_sd"]))
        ineq = base["ineq"]
        zs = [self.spread_z.get(k) for k in codes if self.spread_z.get(k) is not None] if getattr(self, "spread_z", None) else []
        if zs:                                         # its towns more (or less) unequal than the country's other regions'
            ineq += LOCAL["spread"] * sum(zs) / len(zs)
        return dict(base, pov=round(max(-1.0, min(1.0, pov)), 4), ineq=round(max(-1.0, min(2.0, ineq)), 4))

    def reach(self, n):
        """The share of a country's people living with its conflict (see CONFLICT_REACH); 1 if that's switched off."""
        if not CONFLICT_REACH or not n.get("conflict"):
            return 1.0
        return min(1.0, CONFLICT_REACH[n.get("conflict_level", 1)] / max(1.0, n["pop"]))

    def develop(self, live):
        """Development targets for this month (see DEVELOPMENT): {code: (target usual pace, investment % of GDP)}."""
        if not DEVELOPMENT["on"]:
            return {}
        D = getattr(self, "_devdata", None)
        if D is None:
            try:
                D = json.load(open(wfile("development.json"), encoding="utf-8"))
            except (OSError, ValueError):
                D = {}
            self._devdata = D
        if not D:
            return {}
        G, I, C = D["growth"], D["investment"], D["countries"]
        raw = self.raw_nations()
        rule, out = {}, {}
        for n in live:
            L, ec, r = n.get("life"), n.get("econ"), raw.get(n["code"])
            if not L or not ec or not r or not r.get("gdp") or not L.get("gdp"):
                continue
            c = C.get(n["code"]) or {}
            ly = math.log(L["gdp"] * (c.get("ppp", r["gdp"]) / r["gdp"]))       # income per person now, real PPP scale
            # only within the incomes the rule was measured on (real countries, $1,048 to $134,549 a person): stretched
            # past them, it had the richest simulated economies shrinking every year (Dec 20, 2026)
            ly = max(math.log(1048.0), min(math.log(134549.0), ly))
            school = c.get("school") or max(5.0, D["school_line"][0] * ly + D["school_line"][1])
            lt = math.log(max(5.0, n.get("open") or c.get("trade") or 50))
            past = ec.get("usual", 2.0)
            fdi = I["const"] + I["log_income"] * ly + I["recent_growth"] * past + I["log_trade"] * lt + I["log_pop"] * math.log(max(1e4, n["pop"]))
            fdi = max(-2.0, min(15.0, fdi))
            rule[n["code"]] = G["log_income"] * ly + G["school"] * min(130, school) / 100 + G["log_trade"] * lt + G["fdi"] * fdi
            help_ = DEVELOPMENT["help"] if n.get("spotlight") else 0.0       # helpers as catalysts (game rule)
            out[n["code"]] = [None, fdi + help_, G["fdi"] * help_]
        if not rule:
            return {}
        # centred so the average target equals today's average usual pace, also where targets meet the limits
        # (-1% and 8% a year): the shift is found in a few steps
        # the real world's average pace (DEVELOPMENT["world_pace"]); it was today's average in the simulation, which
        # drifted down for 165 years until rich economies shrank every year (Dec 20, 2026)
        um = DEVELOPMENT.get("world_pace") or sum(n["econ"]["usual"] for n in live if n["code"] in rule) / len(rule)
        off = um - sum(rule.values()) / len(rule)
        clip = lambda x: max(-1.0, min(8.0, x))
        for _ in range(30):
            gap = um - sum(clip(rule[k] + off) for k in rule) / len(rule)
            if abs(gap) < 1e-4:
                break
            off += gap
        for k, v in out.items():
            v[0] = clip(rule[k] + off) if not v[2] else clip(rule[k] + off + v[2])
        return out

    def sea_level(self, year):
        """Global sea level, metres above 1995-2014 (see SEA_LEVEL)."""
        P = SEA_LEVEL
        if year >= P[-1][0]:
            return P[-1][1] + (P[-1][1] - P[-2][1]) / (P[-1][0] - P[-2][0]) * (year - P[-1][0])
        for (y0, v0), (y1, v1) in zip(P, P[1:]):
            if year <= y1:
                return v0 + (v1 - v0) * max(0.0, year - y0) / (y1 - y0)
        return 0.0

    def glow(self, n):
        """Night lights against the start (see FUTURE): the whole economy's growth, to the power 1.5."""
        r = self.raw_nations().get(n["code"]) or {}
        L = n.get("life") or {}
        if not r.get("gdp") or not r.get("pop") or not L.get("gdp"):
            return 1.0
        x = (L["gdp"] * n["pop"]) / (r["gdp"] * r["pop"])
        return max(0.02, min(60.0, x ** FUTURE["glow_elast"]))

    @staticmethod
    def km(a, b):
        R = math.pi / 180
        x = math.sin(a[0] * R) * math.sin(b[0] * R) + math.cos(a[0] * R) * math.cos(b[0] * R) * math.cos((a[1] - b[1]) * R)
        return 6371 * math.acos(max(-1.0, min(1.0, x)))

    def rail_route(self, a, b, cities):
        """The cities a rail line runs through between a and b (Dec 19, 2026): those of the country's largest that lie
        along the way, within a corridor a quarter as wide as the line is long, in order. Drawn hop by hop on the globe,
        so a line follows the land like a railway instead of one arc like a flight."""
        L = self.km(a, b)
        if L < 300:
            return []
        out = []
        land = next((c[5:6] for c in cities if abs(c[1] - a[0]) < 0.01 and abs(c[2] - a[1]) < 0.01), None)
        for c in cities:
            if land is not None and c[5:6] != land:                     # only cities on the line's own land
                continue
            p = [c[1], c[2]]
            da, db = self.km(a, p), self.km(p, b)
            if da < 80 or db < 80:
                continue
            t = (da * da - db * db + L * L) / (2 * L * L)              # how far along (0 at a, 1 at b)
            off = math.sqrt(max(0.0, da * da - (t * L) ** 2))          # how far off the straight line
            if 0.05 < t < 0.95 and off < 0.25 * L:
                out.append((t, [round(p[0], 3), round(p[1], 3)]))
        return [p for _, p in sorted(out)]

    def future_month(self, e, live, say, rnd):
        """Technology eras and building projects (see FUTURE, ERAS, PROJECTS: game rules), and the sea level."""
        year = self.sim_year()
        if not FUTURE["on"] or not year:
            return
        W = self.w
        sea = self.sea_level(year + (e % 12) / 12)
        W["sea"] = round(sea, 3)
        inc = {n["code"]: (n.get("life") or {}).get("gdp") or 0.0 for n in live}
        # eras: invented when the richest tenth of countries get there; one new one a month at most
        F = W.setdefault("future", dict(eras=0))
        rich = sorted(inc.values())
        frontier = rich[int(0.9 * (len(rich) - 1))] if rich else 0.0
        if F["eras"] < len(ERAS) and frontier >= ERAS[F["eras"]][0]:
            say(None, "TECH", ERAS[F["eras"]][2])
            F["eras"] += 1
        told = 0
        for n in live:
            k = sum(1 for T in ERAS[:F["eras"]] if inc[n["code"]] >= T[0])
            old = n.get("era")
            n["era"] = k
            es = n.setdefault("era_since", [])            # when each era arrived (see ERA_FX); falling back keeps what was built
            while len(es) < k:
                es.append(e)
            if old is not None and k > old and n["pop"] >= 15e6 and told < 3:
                say(n, "TECH", ERAS[k - 1][3].format(c=the(n["name"]), C=cap(the(n["name"]))))
                told += 1
        # building projects
        if not hasattr(self, "_places"):
            try:
                self._places = json.load(open(wfile("future_places.json"), encoding="utf-8"))["cities"]
            except (OSError, ValueError, KeyError):
                self._places = {}
        P = W.setdefault("projects", [])
        for p in P:                                     # openings
            if p["state"] == 0 and e >= p["open"]:
                p["state"] = 1
                n = W["nations"].get(p["code"])
                if n and (n["pop"] >= 40e6 or p["kind"] in ("spaceport", "elevator")):
                    say(n, "BUILD", f"{p['name']} opens.")
        oversea = []
        for p in P:                                     # lines from before the routes (Dec 19, 2026): route them once
            if p["kind"] == "rail" and p.get("b"):
                n = W["nations"].get(p["code"])
                cs0 = self._places.get((n or {}).get("num") or "") or []
                at = lambda q: next((c for c in cs0 if abs(c[1] - q[0]) < 0.01 and abs(c[2] - q[1]) < 0.01), None)
                ca, cb = at(p["a"]), at(p["b"])
                if ca and cb and len(ca) > 5 and len(cb) > 5 and ca[5] != cb[5]:
                    oversea.append(p); continue         # across open sea (island to island): a railway can't, so it goes
                if "via" not in p:
                    p["via"] = self.rail_route(p["a"], p["b"], cs0)
        if oversea:
            W["projects"] = P = [p for p in P if not any(p is x for x in oversea)]
        busy = {(p["code"], p["kind"]) for p in P if p["state"] == 0}
        elevators = sum(1 for p in P if p["kind"] == "elevator")
        for n in live:
            cs = self._places.get(n.get("num") or "") or []
            if not cs:
                continue
            y, ec = inc[n["code"]], n.get("econ") or {}
            rate = (FUTURE["projects_per_year"] * min(1.5, y / 30000) ** 0.5 * max(0.3, min(2.5, math.sqrt(n["pop"] / 30e6)))
                    * (0.6 + max(0.0, min(1.4, ec.get("growth", 0.0) / 3))))
            if n["conflict"] or rnd.random() >= monthly(rate):
                continue
            era = n.get("era", 0)
            coast = [c for c in cs if c[4]]
            opts = {}
            if y >= 12000 and len([c for c in cs[1:] if c[5:6] == cs[0][5:6]]) >= 1: opts["rail"] = PROJECTS["rail"][0]   # another city on the same land
            if y >= 8000 and n["pop"] >= 10e6: opts["newcity"] = PROJECTS["newcity"][0]
            if y >= 6000: opts["solar"] = PROJECTS["solar"][0]
            if coast and n["code"] not in LANDLOCKED and sea >= 0.2 and y >= 15000: opts["seawall"] = PROJECTS["seawall"][0] * sea
            if era >= 2: opts["fusion"] = PROJECTS["fusion"][0]
            if coast and n["code"] not in LANDLOCKED and era >= 2 and y >= 150000:
                opts["seacity"] = PROJECTS["seacity"][0] * (1 + 2 * sea)
            if era >= 6 and y >= 50000: opts["spaceport"] = PROJECTS["spaceport"][0]
            eq = [c for c in cs if abs(c[1]) <= 8]
            if era >= 8 and eq and elevators < 3: opts["elevator"] = PROJECTS["elevator"][0]
            opts = {k: w for k, w in opts.items() if (n["code"], k) not in busy}
            if not opts:
                continue
            kind = rnd.choices(list(opts), weights=list(opts.values()))[0]
            c0 = cs[0] if kind not in ("seawall", "seacity") else rnd.choice(coast[:3])
            if kind == "elevator": c0 = eq[0]
            a, b = [c0[1], c0[2]], None
            def near(c, km):
                t = rnd.uniform(0, 2 * math.pi); d = rnd.uniform(0.5, 1.0) * km
                return [round(c[1] + d / 111 * math.cos(t), 3), round(c[2] + d / (111 * max(0.2, math.cos(math.radians(c[1])))) * math.sin(t), 3)]
            if kind == "rail":
                # a partner city a real high-speed line could reach: 150-1,500 km away (the longest real ones, like
                # Beijing-Guangzhou, run about 2,300 km, but most are under 1,500)
                land = [c for c in cs[1:] if c[5:6] == c0[5:6]]            # on the same land (bridges and tunnels count)
                near = [c for c in land if 150 <= self.km([c0[1], c0[2]], [c[1], c[2]]) <= 1500]
                c1 = rnd.choice(near[:3]) if near else min(land, key=lambda c: self.km([c0[1], c0[2]], [c[1], c[2]]))
                b = [c1[1], c1[2]]
                name = f"The high-speed line from {c0[0]} to {c1[0]}"
            elif kind == "newcity":
                a = near(c0, 40); name = f"A new city near {c0[0]}"
            elif kind == "solar":
                c0 = rnd.choice(cs[:4]); a = near(c0, 35); name = f"A giant solar farm near {c0[0]}"
            elif kind == "seawall":
                name = f"The {c0[0]} sea wall"
            elif kind == "seacity":
                # out to sea, away from the middle of the country (the globe moves it onto open water if it lands on shore)
                mid = self._latlng_of(n["code"])
                dy, dx = c0[1] - mid[0], (c0[2] - mid[1]) * max(0.2, math.cos(math.radians(c0[1])))
                d = math.hypot(dx, dy) or 1.0
                km = rnd.uniform(15, 40)
                a = [round(c0[1] + km / 111 * dy / d, 3), round(c0[2] + km / (111 * max(0.2, math.cos(math.radians(c0[1])))) * dx / d, 3)]
                name = f"A floating city off {c0[0]}"
            elif kind == "fusion":
                c0 = rnd.choice(cs[:4]); a = near(c0, 25); name = f"The {c0[0]} fusion power plant"
            elif kind == "spaceport":
                c0 = min(cs[:5], key=lambda c: abs(c[1])); a = near(c0, 30); name = f"The {c0[0]} spaceport"
            else:
                name = f"The {c0[0]} space elevator"; elevators += 1
            lo, hi = PROJECTS[kind][1]
            P.append(dict(kind=kind, code=n["code"], num=n.get("num"), name=name, a=a, b=b, start=e,
                          via=self.rail_route(a, b, cs) if kind == "rail" and b else None,
                          open=e + 12 * rnd.randint(lo, hi), state=0))
            busy.add((n["code"], kind))
            if n["pop"] >= 60e6 or kind in ("spaceport", "elevator", "seacity"):
                say(n, "BUILD", f"Work begins on {name[0].lower() + name[1:]} in {the(n['name'])}.")
        if len(P) > FUTURE["keep"]:                     # the oldest finished ones make room
            done = [p for p in P if p["state"] == 1]
            drop = {id(p) for p in done[:len(P) - FUTURE["keep"]]}
            W["projects"] = [p for p in P if id(p) not in drop]

    def regime_fix(self, live, rnd):
        """Once per world: the real kind of government (world/regimes.json, from Regimes of the World) for countries
        that started without it. From Dec 5 to Dec 14, 2026 that download read nothing (Our World in Data began
        writing the kinds out in words), so worlds started then guessed each country's kind of government from the
        'voice' statistic alone. A country whose government is still that first guess takes the real kind now; one
        whose government changed in the simulation (a coup, an opening, backsliding) keeps its own history."""
        W = self.w
        if W.get("regime_fix"):
            return
        try:
            rg = json.load(open(wfile("regimes.json"), encoding="utf-8"))["regime"]
        except (OSError, ValueError, KeyError):
            return                                  # no file yet: try again next month
        raw, changed = self.raw_nations(), 0
        for n in live:
            r = raw.get(n["code"])
            if not r or r.get("regime") is not None or n["code"] not in rg:
                continue                            # started with the real kind already, or no data for it
            voice = float(r.get("voice", 0))
            first = "dem" if voice > 0.3 else "aut" if voice < -0.75 else "hyb"
            real = {0: "aut", 1: "hyb", 2: "dem", 3: "dem"}.get(int(rg[n["code"]][0]), "hyb")
            if n["gov"] != first or real == first:
                continue
            pts = party_set(n["code"], n["region"], real, random.Random("pol:" + n["code"]))
            n.update(gov=real, title=office(n["code"], n["region"], real), parties=pts,
                     ruling=rnd.choice(pts) if real == "dem" else "the ruling party")
            if real in ("dem", "hyb") and not n.get("next_election"):
                n["next_election"] = W["epoch"] + rnd.randint(1, 48)
            changed += 1
        W["regime_fix"] = dict(date=self.date(), changed=changed)
        print(f"World: kind of government from Regimes of the World for {changed} countries that started without it", flush=True)

    def enso_step(self, e, say):
        """The month's El Nino / La Nina, and what it does where (each nation's "enso": drought, flood, rain strengths).
        Returns the push on world food prices. A world that didn't have it yet (one started before Dec 13, 2026) picks
        it up from the last real value, run on to the world's own month, so it needs no new start."""
        W, N = self.w, self.w["nations"]
        D = enso_data()
        if not ENSO_ON or not D or not W.get("start"):
            for n in N.values():
                n.pop("enso", None)
            return 0.0
        rec = D["record"]
        key = lambda a: f"{a // 12}-{a % 12 + 1:02d}"
        now = W["start"][0] * 12 + W["start"][1] - 1 + e - W.get("warmup", 0)     # the month being closed
        rnd = random.Random(W["seed"] * 7907 + e)
        S = W.get("enso")
        if not S:
            last = max(int(k[:4]) * 12 + int(k[5:]) - 1 for k in rec)
            if now <= last and key(now) in rec and key(now - 1) in rec:
                S = dict(x=rec[key(now)], x1=rec[key(now - 1)], at=now, hist=[rec[key(a)] for a in range(now - 11, now + 1) if key(a) in rec])
            else:                                     # run on from the last real value to this world's month
                r0 = random.Random(W["seed"] * 7919 + last)
                x, x1 = rec[key(last)], rec[key(last - 1)]
                hist = [rec[key(a)] for a in range(last - 11, last + 1) if key(a) in rec]
                for a in range(last + 1, now + 1):
                    x, x1 = enso_next(D, a % 12, x, x1, r0), x
                    hist = (hist + [round(x, 4)])[-12:]
                S = dict(x=x, x1=x1, at=now, hist=hist)
            S.update(phase=None, told=[], strong=False)
            W["enso"] = S
        while S["at"] < now:
            a = S["at"] + 1
            nx = rec.get(key(a)) if key(a) in rec else enso_next(D, a % 12, S["x"], S["x1"], rnd)
            S["x1"], S["x"], S["at"] = S["x"], round(nx, 4), a
            S["hist"] = (S.get("hist", []) + [S["x"]])[-12:]
        x = S["x"]
        phase = "el_nino" if x >= 0.5 else "la_nina" if x <= -0.5 else None
        name = {"el_nino": "El Ni\u00f1o", "la_nina": "La Ni\u00f1a"}
        if phase != S.get("phase"):
            if S.get("phase"):
                say(None, "CLIMATE", f"{name[S['phase']]} has faded; the Pacific is back to normal for now.")
            if phase:
                say(None, "CLIMATE", f"{name[phase]} has formed in the Pacific: forecasters warn of drought in some regions and floods in others."
                    if phase == "el_nino" else f"{name[phase]} has formed in the Pacific, bringing drought to some regions and heavy rain to others.")
            S.update(phase=phase, told=[] if phase else S.get("told", []), strong=False)   # (effects outlast the phase: see ENSO_LAG)
        if phase and abs(x) >= 1.5 and not S.get("strong"):
            S["strong"] = True
            say(None, "CLIMATE", f"The {name[phase]} is now a strong one ({abs(x):.1f}\u00b0C {'above' if x > 0 else 'below'} normal in the Pacific).")
        fx = enso_effects(D, S.get("hist") or [x])           # what reaches harvests and people now (see ENSO_LAG)
        for c, n in N.items():
            eff = fx.get(c)
            if eff:
                n["enso"] = eff
                if max(eff.values()) >= 0.8 and c not in S["told"] and n.get("last") and n["pop"] >= 2e6:
                    S["told"].append(c)
                    ph = name["el_nino" if sum(S["hist"][-10:-3] or [x]) > 0 else "la_nina"]
                    if eff.get("dry", 0) >= 0.8:
                        say(n, "CLIMATE", f"Drought brought by {ph} withers harvests in {the(n['name'])}; food prices climb.")
                    elif eff.get("flood", 0) >= 0.8:
                        say(n, "CLIMATE", f"Floods brought by {ph} drive thousands from their homes in {the(n['name'])}.")
            else:
                n.pop("enso", None)
        return ENSO_FX["world_food"] * max(0.0, x - 1.0)

    def cyclone_basins(self, code):
        """Which tropical cyclone basins a country lies in (by where it lies; none if landlocked)."""
        if code in LANDLOCKED:
            return []
        la, lo = self._latlng_of(code)
        out = []
        for b, ((a0, a1), (o0, o1), *_rest) in CYCLONE_BASINS.items():
            lo2 = lo if o1 <= 180 else (lo % 360)
            if a0 <= la <= a1 and o0 <= lo2 <= o1:
                out.append(b)
        return out

    def cyclones_month(self, e, rnd, live, say):
        """Major tropical cyclones striking countries (see CYCLONE)."""
        if not CYCLONE["on"]:
            return
        year = self.sim_year()
        if not year:
            return
        m = (self.w["start"][1] - 1 + e - self.w.get("warmup", 0)) % 12
        x = (self.w.get("enso") or {}).get("x", 0.0)
        warm = 1 + CYCLONE["warm"] * max(0.0, warming_at(year) - warming_at(2023))
        if not hasattr(self, "_basins"):
            self._basins = {}
        for n in live:
            hits = n.get("cyclone_hits")
            if hits:                                        # strikes wear off after CYCLONE["years"]
                n["cyclone_hits"] = [h for h in hits if e - h < 12 * CYCLONE["years"]]
            bs = self._basins.get(n["code"])
            if bs is None:
                bs = self._basins[n["code"]] = self.cyclone_basins(n["code"])
            for b in bs:
                _, _, peak, spread, word = CYCLONE_BASINS[b]
                d = ((m - peak + 18) % 12) - 6
                season = math.exp(-d * d / (2 * spread * spread)) / (spread * math.sqrt(2 * math.pi))   # share of the year's storms this month
                en = math.exp(CYCLONE["atl_enso"] * x) if b == "atlantic" else math.exp(CYCLONE["epac_enso"] * x) if b == "east_pacific" else 1.0
                if rnd.random() < CYCLONE["per_year"] * season * en * warm / len(bs):
                    n.setdefault("cyclone_hits", []).append(e)
                    say(n, "STORM", f"A major {word} strikes {the(n['name'])}, flattening homes and wrecking roads and crops; recovery will take years.")

    def ocean_drag(self, n):
        """Growth lost to the ocean this year: cyclones still being recovered from, and El Nino's toll on the fisheries."""
        d = CYCLONE["drag"] * len(n.get("cyclone_hits") or [])
        f = FISH_ENSO.get(n["code"])
        if f:
            x = (self.w.get("enso") or {}).get("x", 0.0)
            d += f * max(0.0, min(1.0, (x - 0.5) / 1.5))
        return d

    def enso_farm(self, n):
        """How much of a country lives off farming, roughly: most in the poorest countries, little in the richest."""
        return 0.1 + 0.9 * (1 - n.get("rich", 0.5)) ** 1.5

    def war_share(self, n):
        """How much of the economy a conflict drags on: all of it in a major war (mobilisation, the budget, trade), only
        the fighting's own region in a minor one. Before Dec 10, 2026 any conflict hit a whole country's growth, budget,
        technology and markets, so a minor insurgency reaching 0.2% of Chinese sank China's economy for 9 years."""
        if not n.get("conflict"):
            return 0.0
        if not WAR_SHARE_ON:
            return 1.0
        return 1.0 if n.get("conflict_level", 1) == 2 else self.reach(n)

    def health_gain(self, n):
        """Stress eased by the years of healthy life gained since the world began (see HEALTH_GAIN)."""
        if not HEALTH_GAIN:
            return 0.0
        yrs = max(0.0, (self.w["epoch"] - self.w.get("warmup", 0)) / 12)
        z = (getattr(self, "hv_le", None) or {}).get(n["code"], 0.0)      # + means shorter lives than the world's
        rate = HEALTH_GAIN["low"] if z > 0.5 else HEALTH_GAIN["high"] if z < -0.5 else HEALTH_GAIN["mid"]
        return round(HAPPY_PUSH.get("life_expectancy", 0.0) * min(HEALTH_GAIN_CAP, rate * yrs) / LE_SD, 4)

    def gdl_stress(self, c, codes):
        """Extra day-to-day stress for a group of regions where people live shorter lives than the country average."""
        rs = {r["code"]: r for r in self.regions.get(c, []) if r.get("lifexp")}
        if not rs:
            return 0.0
        pop = sum(r["pop"] for r in rs.values())
        nat = sum(r["lifexp"] * r["pop"] for r in rs.values()) / pop
        g = [rs[k] for k in codes if k in rs]
        if not g:
            return 0.0
        le = sum(r["lifexp"] * r["pop"] for r in g) / sum(r["pop"] for r in g)
        return round(HAPPY_PUSH.get("life_expectancy", 0.0) * max(-2.5, min(2.5, (nat - le) / LE_SD)), 4)

    def county_edu_shift(self, fips_list, base):
        """Degrees and income inequality of a group of counties against the US average (see LOCAL)."""
        E = getattr(self, "county_edu", None) or {}
        if not E:
            return {}
        C = self.counties
        if not hasattr(self, "_edu_avg"):
            avg = lambda k: (sum(E[f][k] * C[f]["pop"] for f in E if f in C and k in E[f]) / max(1, sum(C[f]["pop"] for f in E if f in C and k in E[f])))
            self._edu_avg = dict(bach=avg("bach"), gini=avg("gini"), nohs=avg("nohs"))
        A = self._edu_avg
        out = {}
        # education: a degree share (more is better) or the share without a high school diploma (more is worse)
        for k, feat, sd, sign, wgt in (("bach", "pov", LOCAL["bach_sd"], -1, DRIVERS["edu"]), ("nohs", "pov", LOCAL["nohs_sd"], 1, DRIVERS["edu"]),
                                       ("gini", "ineq", LOCAL["gini_sd"], 1, 0.5)):
            if feat in out and k == "nohs":
                continue
            v = [(E[f][k], C[f]["pop"]) for f in fips_list if f in E and f in C and k in E[f]]
            if v:
                x = sum(a * b for a, b in v) / max(1, sum(b for _, b in v))
                out[feat] = round(max(-1.0, min(2.0, base[feat] + sign * wgt * max(-2.0, min(2.0, (x - A[k]) / sd)))), 4)
        return out

    def county_feat(self, fips_list):
        """A group of counties' conditions: the US's own, moved by how far the group is from the US average."""
        n = self.w["nations"][COUNTY_NATION]
        base = dict(n["feat"])
        C = self.counties
        if not hasattr(self, "_us_avg"):
            pop = sum(c["pop"] for c in C.values())
            avg = lambda k: sum(c[k] * c["pop"] for c in C.values() if k in c) / max(1, sum(c["pop"] for c in C.values() if k in c))
            urb = lambda c: 100 / (1 + math.exp(-1.3 * (math.log(max(0.1, c["pop"] / c["land_km2"])) - math.log(60)))) if c.get("land_km2") else None
            self._urb = urb
            self._us_avg = dict(pov150=avg("pov150"), unemp=avg("unemp"), age65=avg("age65"), broad=avg("broad"),
                                urban=sum(urb(c) * c["pop"] for c in C.values() if urb(c) is not None) / max(1, sum(c["pop"] for c in C.values() if urb(c) is not None)))
        A, cs = self._us_avg, [C[f] for f in fips_list if f in C]
        if not cs:
            return base
        w = sum(c["pop"] for c in cs)
        g = lambda k: sum(c.get(k, A[k]) * c["pop"] for c in cs) / w
        urbs = [(self._urb(c), c["pop"]) for c in cs if self._urb(c) is not None]
        urban = sum(u * p for u, p in urbs) / sum(p for _, p in urbs) if urbs else A["urban"]
        clip = lambda v, lo, hi: max(lo, min(hi, v))
        f = dict(base,
                    pov=round(clip(base["pov"] + 0.4 * math.log(max(1.0, g("pov150")) / max(1.0, A["pov150"])), -1.0, 1.0), 4),
                    unemp=round(clip(base["unemp"] + (g("unemp") - A["unemp"]) / 8.0, -1.0, 1.5), 4),
                    dens=round(clip(base["dens"] + (urban - A["urban"]) / 35.0, -1.0, 1.0), 4),
                    young=round(clip(base["young"] - (g("age65") - A["age65"]) / 8.0, -1.0, 1.0), 4),
                    net=round(clip(base["net"] - (g("broad") - A["broad"]) / 35.0, -1.0, 1.0), 4))
        f.update(self.county_edu_shift(fips_list, f))         # degrees and inequality, county by county (see LOCAL)
        return f

    def region_feat(self, k, code):
        if code in (self.w.get("town_regions") or {}).get(str(k), {}):
            cache = self.__dict__.setdefault("_rfeat", {})
            if (k, code) not in cache:
                cache[(k, code)] = self.town_feat(k, code)
            return cache[(k, code)]
        fs = (self.w.get("county_regions") or {}).get(str(k), {}).get(code)
        if fs is None:
            gc = (self.w.get("gdl_regions") or {}).get(str(k), {}).get(code)
            if gc is None:
                return self.w["nations"][code.split("#")[0]]["feat"]
            cache = self.__dict__.setdefault("_rfeat", {})
            if (k, code) not in cache:
                cache[(k, code)] = self.gdl_feat(code.split("#")[0], gc)
            return cache[(k, code)]
        cache = self.__dict__.setdefault("_rfeat", {})
        if (k, code) not in cache:
            cache[(k, code)] = self.county_feat(fs)
        return cache[(k, code)]

    def region_pressure(self, k, code):
        c = code.split("#")[0]
        p = self.pressure(self.w["nations"][c])
        gc = (self.w.get("gdl_regions") or {}).get(str(k), {}).get(code)
        if gc:
            cache = self.__dict__.setdefault("_rstress", {})
            if (k, code) not in cache:
                cache[(k, code)] = self.gdl_stress(c, gc)
            p = dict(p, stress=round(max(-9.5, min(9.5, p["stress"] + TRAJECTORY * cache[(k, code)])), 4))
        return p

    def set_conflict_levels(self):
        """Once, for worlds made before conflicts had a size: today's real conflicts take their UCDP size
        (major at 1,000+ battle deaths a year); conflicts the simulation started count as minor."""
        try:
            today = json.load(open(wfile("today.json"), encoding="utf-8")).get("conflicts", {})
        except (OSError, ValueError):
            today = {}
        for c, n in self.w["nations"].items():
            if n.get("conflict"):
                x = today.get(c) or {}
                n["conflict_level"] = 2 if x.get("intensity") == 2 else 1
        self.w["conflict_levels"] = time.strftime("%Y-%m-%d")

    def repair_population(self):
        """Once, for worlds made before refugee flows were capped: an uncapped flight from war zones had emptied
        some countries (and overfilled their neighbours) far beyond anything real. Put every country back to its
        real share of today's simulated world population, keeping the world total."""
        src = (wfile("nations.json") if os.path.exists(wfile("nations.json")) else os.path.join(self.engine_dir, "sim_data", "world", "nations.json"))
        try:
            d = json.load(open(src, encoding="utf-8"))
        except (OSError, ValueError):
            return
        real = {n["iso3"]: float(n["pop"]) for n in d["nations"] if n.get("pop")}
        N = self.w["nations"]
        now = sum(n["pop"] for n in N.values()); base = sum(real.get(c, 0.0) for c in N)
        if now <= 0 or base <= 0:
            return
        moved = 0.0
        for c, n in N.items():
            if c in real:
                new = real[c] * now / base
                moved += abs(new - n["pop"]); n["pop"] = new
            n["mig_year"] = 0.0
        self.w["pop_fix_1"] = time.strftime("%Y-%m-%d")
        print(f"Population repaired after the refugee-flow fix: {moved / 2 / 1e6:,.0f} million people put back where they belong")

    def create(self, target_agents, seed):
        src = (wfile("nations.json") if os.path.exists(wfile("nations.json")) else os.path.join(self.engine_dir, "sim_data", "world", "nations.json"))
        if not os.path.exists(src):
            raise SystemExit("No world data yet: run  python world/world_data.py  first.")
        d = json.load(open(src, encoding="utf-8"))
        nations = [n for n in d["nations"] if n["iso3"] not in ("SCG", "ANT")]     # entities that no longer exist
        total = sum(n["pop"] for n in nations)
        scale = max(100, round(total / target_agents))
        rnd = random.Random(seed)
        N = {}
        for n in nations:
            r = random.Random("pol:" + n["iso3"])
            voice = float(n.get("voice", 0))
            if n.get("regime") is not None:       # Regimes of the World, when it downloaded
                gov = {0: "aut", 1: "hyb", 2: "dem", 3: "dem"}.get(int(n["regime"]), "hyb")
            else:
                gov = "dem" if voice > 0.3 else "aut" if voice < -0.75 else "hyb"
            pts = party_set(n["iso3"], n["region"], gov, r)
            title = office(n["iso3"], n["region"], gov)
            N[n["iso3"]] = dict(
                code=n["iso3"], num=n["num"], name=n["name"], region=n["region"], borders=[b for b in n["borders"]],
                pop=float(n["pop"]), agents=int(max(300, min(NATION_MAX, round(n["pop"] / scale)))),
                feat=WK.features(n), stats={k: n.get(k) for k in ("homicide", "suicide", "netmig", "gdp", "unemp", "gini", "happiness", "happiness_year")},
                demonym=n.get("demonym", ""), gov=gov, title=title, parties=pts, ruling=r.choice(pts) if gov == "dem" else "the ruling party",
                stab=max(0.05, min(0.95, 0.5 + float(n.get("stable", 0)) / 4)),
                next_election=r.randint(1, 48) if gov in ("dem", "hyb") else None,
                protests=0, crackdown=0, conflict=False, conflict_since=None, coup_recent=0, transition=None,
                rating=False, turnover=0, standoff=0, refugees_in=0.0, last=None, series=[])
        # a copy of the real world today: countries in armed conflict now start in conflict (world/today.json)
        today = {}
        try:
            today = json.load(open(wfile("today.json"), encoding="utf-8"))
        except (OSError, ValueError):
            print("No world/today.json: the world starts with every country at peace (run world/today_data.py).")
        start = start_month()
        for c, x in today.get("conflicts", {}).items():
            if c in N:
                N[c].update(conflict=True, conflict_since=-12 * max(0, start.tm_year - int(x.get("since", start.tm_year))),
                            conflict_level=2 if x.get("intensity") == 2 else 1)
                N[c].update(conflict_detail(x, N))
        codes = sorted(N, key=lambda c: (N[c]["region"], -N[c]["pop"]))
        shards, cur, size = [], [], 0
        for c in codes:
            if size + N[c]["agents"] > SHARD_AGENTS and cur:
                shards.append(cur); cur, size = [], 0
            cur.append(c); size += N[c]["agents"]
        if cur:
            shards.append(cur)
        print(f"New world: {len(N)} nations, {total / 1e9:.2f} billion people, 1 simulated person = {scale:,} real, "
              f"{sum(n['agents'] for n in N.values()):,} simulated people in {len(shards)} shards")
        if today.get("conflicts"):
            print(f"Starting as today's real world: {sum(1 for n in N.values() if n['conflict'])} countries in armed conflict ({today.get('source')}).")
        w = dict(created=time.strftime("%Y-%m-%d"), epoch=0, scale=scale, seed=seed, data=d.get("meta", {}),
                 start=[start.tm_year, start.tm_mon], version=sim_version(), region_cap=REGION_CAP, warmup=WARMUP, growth_rule=0, pop_fix_1="new", today=dict(source=today.get("source"), year=today.get("year")) if today else None,
                 nations=N, shards=shards, events=[], world_series=[])
        self.build_layers(w)
        return w

    def county_groups(self, total, min_agents):
        """The US's simulated people at one level, shared out over its counties by population; small counties
        are grouped with their neighbours in the same state (in FIPS order) until a group has min_agents.
        Returns [(code, agents, [fips...])]."""
        C = self.counties
        pop = sum(c["pop"] for c in C.values()) or 1
        out, cur, acc, prev_st = [], [], 0.0, None
        for f in sorted(C):
            st = f[:2]
            if cur and st != prev_st and acc >= min_agents / 2:
                out.append((cur, acc)); cur, acc = [], 0.0
            cur.append(f); acc += total * C[f]["pop"] / pop; prev_st = st
            if acc >= min_agents:
                out.append((cur, acc)); cur, acc = [], 0.0
        if cur:
            if out and acc < min_agents / 2:
                out[-1] = (out[-1][0] + cur, out[-1][1] + acc)
            else:
                out.append((cur, acc))
        return [(f"{COUNTY_NATION}#{i}", max(50, int(round(a))), fs) for i, (fs, a) in enumerate(out)]

    def build_layers(self, w):
        """Regions and pieces for the finer levels (worlds made before levels existed get them on load)."""
        N = w["nations"]
        codes = sorted(N, key=lambda c: (N[c]["region"], -N[c]["pop"]))
        layers = []
        w["county_regions"] = {}
        w["gdl_regions"] = {}
        w["town_regions"] = {}
        for k, L in enumerate(LAYERS):
            if k == 0:
                continue
            pieces, cur, size = [], [], 0
            for c in codes:
                total = int(min(N[c]["agents"] * L["mult"], max(N[c]["agents"], N[c]["pop"] / 10)))
                if k == len(LAYERS) - 1 and c in (getattr(self, "towns", None) or {}) and total >= 200:
                    groups = self.town_groups(c, total, max(100, L["piece"] // 250))
                    groups = self.cap_groups(c, groups, min(REGION_CAP, L["piece"]))
                    w["gdl_regions"].setdefault(str(k), {}).update({code: x["gdl"] for code, _, x in groups})
                    w.setdefault("town_regions", {})[str(k)] = dict(w.get("town_regions", {}).get(str(k), {}), **{code: x for code, _, x in groups})
                    regions = [(code, a) for code, a, _ in groups]
                elif c == COUNTY_NATION and getattr(self, "counties", None):
                    groups = self.county_groups(total, max(400, L["piece"] // 250))     # at most ~250 regions in a piece
                    groups = self.cap_groups(c, groups, min(REGION_CAP, L["piece"]))
                    w["county_regions"][str(k)] = {code: fs for code, _, fs in groups}
                    regions = [(code, a) for code, a, _ in groups]
                elif c in (getattr(self, "regions", None) or {}) and total >= 200:
                    groups = self.region_groups(c, total, max(100, L["piece"] // 250))
                    groups = self.cap_groups(c, groups, min(REGION_CAP, L["piece"]))
                    w["gdl_regions"].setdefault(str(k), {}).update({code: codes for code, _, codes in groups})
                    regions = [(code, a) for code, a, _ in groups]
                else:
                    r = max(1, math.ceil(total / min(REGION_CAP, L["piece"])))
                    regions = [(f"{c}#{j}", total // r + (1 if j < total % r else 0)) for j in range(r)]
                for code, a in regions:
                    if a < 50:
                        continue
                    if size + a > L["piece"] and cur:
                        pieces.append(cur); cur, size = [], 0
                    cur.append([code, a]); size += a
            if cur:
                pieces.append(cur)
            layers.append(dict(name=L["name"], pieces=pieces))
        w["layers"] = layers
        w.setdefault("detail", {})
        print("Levels of detail: " + ", ".join(f"{x['name']} {sum(a for p in x['pieces'] for _, a in p):,} people in {len(x['pieces'])} pieces"
                                                for x in layers))

    def load_trade(self):
        """Trade openness and market size (World Bank, world/trade_data.py); estimated where there's no figure."""
        got = {}
        for f in ("trade.json", "economy.json"):
            try:
                for c, v in json.load(open(wfile(f) if os.path.exists(wfile(f)) else os.path.join(self.engine_dir, "sim_data", "world", f))).get("countries", {}).items():
                    got.setdefault(c, {}).update(v)
            except (OSError, ValueError):
                pass
        try:
            typical = json.load(open(wfile("inflation.json"), encoding="utf-8"))["countries"]
        except (OSError, ValueError, KeyError):
            typical = {}
        for c, n in self.w["nations"].items():
            t = got.get(c, {})
            lp = math.log10(max(1e4, n["pop"]) / 1e5)
            n["open"] = round(t.get("trade") or (25 + 200 * math.exp(-0.6 * max(0.0, lp))), 1)   # % of GDP: small countries trade more
            n["mktcap"] = t.get("mktcap")
            n["open_real"] = "trade" in t
            n["netmig_real"] = t.get("netmig")                  # real net migration, people a year (World Bank)
            rich = (n["stats"].get("gdp") or 3000) > 25000
            # where prices settle when nothing's going on: about 2% in rich democracies, more elsewhere
            anchor = 2.2 if rich and n["gov"] == "dem" else 3.5 if rich else 5.0 if n["gov"] in ("dem", "hyb") else 7.0
            if INFL_REAL_ANCHOR and c in typical:
                anchor = round(max(1.0, min(15.0, typical[c])), 2)
            usual_g = 2.0 if rich else 4.0
            e = n.get("econ")
            if e and INFL_REAL_ANCHOR and c in typical and not e.get("anchor_set"):
                e["anchor"] = anchor; e["anchor_set"] = True   # once: the real starting point, then the world's own
            g_real = t.get("growth")
            if e and not e.get("usual_real") and g_real is not None:
                # the pace a country settles back to: its own latest real growth (World Bank), blended with the old
                # rule of thumb (2% rich, 4% others), so fast growers like India aren't held to 4%
                e["usual"] = round(max(-1.0, min(8.0, 0.6 * g_real + 0.4 * usual_g)), 2); e["usual_real"] = True
            if not e:
                infl = t.get("infl")
                g = t.get("growth")
                n["econ"] = dict(infl=round(max(-2.0, min(60.0, infl if infl is not None else anchor)), 2),
                                 growth=round(max(-15.0, min(15.0, g if g is not None else usual_g)), 2),
                                 anchor=anchor, usual=round(max(-1.0, min(8.0, 0.6 * g + 0.4 * usual_g)), 2) if g is not None else usual_g,
                                 usual_real=g is not None, rate=round(anchor + 0.5, 2), stag=False, real=infl is not None,
                                 anchor_set=bool(INFL_REAL_ANCHOR and c in typical))
        try:
            debt = json.load(open(wfile("debt.json"), encoding="utf-8"))["countries"]
        except (OSError, ValueError, KeyError):
            debt = {}
            print("world/debt.json is missing: debts are estimated (run update_debt.bat)")
        for c, n in self.w["nations"].items():
            d, f = dict(debt.get(c, {})), n.get("fiscal")
            if not 0 <= d.get("debt", 0) <= 250:
                d.pop("debt")                                   # a data error or a collapse: estimate instead
            if f and (f.get("real") or not d):
                continue
            rich = (n["stats"].get("gdp") or 3000) > 25000
            bal = d.get("balance", -3.0)
            n["fiscal"] = dict(debt=float(d.get("debt", 75.0 if rich else 50.0)), bal=bal, sb=bal, usual=bal, unf=0.0,
                               rev=float(d.get("revenue", 38.0 if rich else 20.0)), rate0=n["econ"]["rate"], real="debt" in d)

    def load_theta(self):
        """Use the California calibration's weights where the names match; defaults for the rest."""
        p = os.path.join(self.engine_dir, "sim_data", "calibrated_weights.json")
        th = {}
        try:
            cal = json.load(open(p))
            cal = cal.get("weights", cal)
            for k, (lo, hi) in WK.WORLD_RANGES.items():
                if isinstance(cal.get(k), (int, float)):
                    th[k] = max(lo, min(hi, float(cal[k])))
        except (OSError, ValueError):
            pass
        return th

    def save(self):
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.w, f, separators=(",", ":"))
        os.replace(tmp, self.path)

    def shard_state_path(self, i):
        return os.path.join(STATE_DIR, f"shard_{i:03d}.b64")

    # ------------------------------------------------------------------ calendar
    def date(self, epoch=None):
        e = self.w["epoch"] if epoch is None else epoch
        months = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
                  "October", "November", "December"]
        if e < self.w.get("warmup", 0):     # still warming up: not on the calendar yet
            return None
        e -= self.w.get("warmup", 0)
        if self.w.get("start"):            # a world started as a copy of the real one runs on the real calendar
            m = self.w["start"][0] * 12 + self.w["start"][1] - 1 + e
            return f"{months[m % 12]} {m // 12}"
        return f"{months[e % 12]}, Year {e // 12 + 1}"

    # ------------------------------------------------------------------ jobs
    def open_epoch(self):
        self.opened = time.time()
        rnd = random.Random(self.w["seed"] * 31 + self.w["epoch"])
        # each piece needs one result, or two from different volunteers for a spot-check
        self.jobs = {i: dict(status="open", need=2 if rnd.random() < CHECK_SHARE else 1, done=[], assigned={}, result=None)
                     for i in range(len(self.w["shards"]))}
        self.djobs = {(k + 1, p): dict(assigned={}, result=None) for k, L in enumerate(self.w.get("layers", []))
                      for p in range(len(L["pieces"]))}
        self.recheck = {}                      # extra checks of finished Low pieces by devices with nothing else to do

    def shard_agents(self, i):
        return sum(self.w["nations"][c]["agents"] for c in self.w["shards"][i])

    def migrate(self, live):
        """Ordinary migration: each month some of the people who want to leave (outside war zones, where the
        refugee step above handles it) actually go. How many want to leave is the simulation's own answer;
        the world total each year is set to the real one (World Bank net arrivals), and they head mostly for
        richer countries, nearby ones, and the places migrants already go."""
        real_in = sum(max(0.0, n.get("netmig_real") or 0.0) for n in live)
        month_total = (real_in or 0.0007 * sum(n["pop"] for n in live)) / 12
        push = lambda c: math.exp(max(-3.0, min(3.0, FLOW * sum(b * self.mig_vars.get(k, {}).get(c, 0.0) for k, b in MIG_PUSH.items()))))
        want = {n["code"]: n["pop"] * n["last"]["leave"] / 1000 / 12 * push(n["code"]) for n in live if n["last"] and not (n["conflict"] and n.get("conflict_level", 1) == 2)}
        if OWN_WORLD:
            # the real world's total only sets the scale, once; after that, more people wanting to leave means more go
            if not self.w.get("mig_k"):
                self.w["mig_k"] = month_total / (sum(want.values()) or 1)
            k = self.w["mig_k"]
        else:
            k = month_total / (sum(want.values()) or 1)

        def pull(d):
            if (d["conflict"] and d.get("conflict_level", 1) == 2) or not d["last"]:
                return 0.0
            if OWN_WORLD:
                # where people head: the diaspora already there (seeded once from the real figures, then built by the
                # world's own arrivals), and how rich, happy and peaceful the place is in the simulation now
                if d.get("diaspora") is None:
                    d["diaspora"] = max(0.0, d.get("netmig_real") or 0.0)
                gdp = (d.get("life") or {}).get("gdp") or d["stats"].get("gdp") or 3000
                m = d["diaspora"] / 1000 + 0.02 * d["pop"] / 1e6 * gdp / 10000 * math.exp(0.5 * (self.happiness(d) - 5.5))
            else:
                m = max(0.0, d.get("netmig_real") or 0.0) / 1000 + 0.02 * d["pop"] / 1e6 * (d["stats"].get("gdp") or 3000) / 10000
            return m * (0.3 if d.get("sanctions", 0) > 0 else 1.0) * d.get("law_migrants", 1.0)
        P = {d["code"]: pull(d) for d in live}
        T = self.ties_seed()
        for n in live:
            n["migrants_in"] = 0.0
            n.setdefault("mig_year", 0.0)
        plan, room, N_ = [], {}, {n["code"]: n for n in live}
        for o in live:
            out = min(want.get(o["code"], 0.0) * k, o["pop"] * 0.002) * MIG_FLOW
            if out <= 0:
                continue
            nb = set(o["borders"])
            ws = [(d, P[d["code"]] * (1.0 if d["code"] in nb else 0.45 if d["region"] == o["region"] else 0.15))
                  for d in live if d is not o and P[d["code"]] > 0]
            tot = sum(w for _, w in ws)
            if tot <= 0:
                continue
            ws0, tot0 = ws, tot                          # the general pull, for whoever doesn't fit where their ties are
            # ties abroad: most leavers go where people from their own country already live (TIES; ties_test.py:
            # on two real decades, 2000-10 and 2010-20, it put the new emigrants in the right places about twice as
            # often, overlap 0.28 -> 0.53 and 0.29 -> 0.51). Seeded once from the UN's 2024 count of who lives where,
            # then built by the world's own moves. Places that draw no one now (war, collapse) get none.
            if TIES and OWN_WORLD:
                if "ties" not in o:
                    o["ties"] = dict(T.get(o["code"], {}))
                ti = o["ties"]
                # a community counts as big as its new home has grown since the count: a place twice the size has room
                # for twice the arrivals (in the real world that ratio barely moves, so the test is the same)
                g0 = self._ties_pop
                tw = {d["code"]: ti.get(d["code"], 0.0) * d["pop"] / (g0.get(d["code"]) or d["pop"])
                      * (0.3 if d.get("sanctions", 0) > 0 else 1.0) * d.get("law_migrants", 1.0) for d, _ in ws}
                tt = sum(tw.values())
                if tt > 0:
                    ws = [(d, (1 - TIES) * w / tot + TIES * tw[d["code"]] / tt) for d, w in ws]
                    tot = 1.0
            plan.append((o, out, ws, tot, ws0, tot0))
            for d, w in ws:
                room[d["code"]] = room.get(d["code"], 0.0) + out * w / tot
        # no place takes in more than TIES_ROOM of its people a month (about 5% a year, the highest real rates, in the
        # Gulf states); whoever doesn't fit stays home (Dec 19, 2026: ties seeded from today's counts, in a world whose
        # populations have moved far from today's, sent more people to Portugal in a month than it had)
        fit = {c: min(1.0, TIES_ROOM * N_[c]["pop"] / v) if v > 0 else 1.0 for c, v in room.items()}
        free = {c: max(0.0, TIES_ROOM * N_[c]["pop"] - room.get(c, 0.0)) for c in N_}
        for o, out, ws, tot, ws0, tot0 in plan:
            go = [(d, out * w / tot * fit[d["code"]]) for d, w in ws]
            spill = out - sum(x for _, x in go)
            if spill > 0:                                # the rest by the general pull, to places with room left
                open_ = [(d, w) for d, w in ws0 if free.get(d["code"], 0.0) > 0]
                t2 = sum(w for _, w in open_)
                if t2 > 0:
                    extra = {d["code"]: spill * w / t2 for d, w in open_}
                    go = [(d, x + extra.pop(d["code"], 0.0)) for d, x in go] + [(N_[c], x) for c, x in extra.items()]
            out = sum(x for _, x in go)
            o["pop"] -= out; o["mig_year"] -= out
            for d, x in go:
                d["pop"] += x; d["mig_year"] += x; d["migrants_in"] += x / max(1.0, d["pop"])
                d["arrived"] = d.get("arrived", 0.0) + x / max(1.0, d["pop"])
                if OWN_WORLD and d.get("diaspora") is not None:
                    d["diaspora"] += x * 12 / 240               # arrivals build the community that draws the next ones (steady state: a year's arrivals)
                if TIES and OWN_WORLD and "ties" in o:
                    o["ties"][d["code"]] = o["ties"].get(d["code"], 0.0) + x
        if OWN_WORLD:
            for d in live:
                if d.get("diaspora"):
                    d["diaspora"] *= 1 - 1 / 240             # and it slowly settles in (a memory of about 20 years)
                if d.get("ties"):                            # emigrants abroad grow old, return or lose touch: about 40 years
                    ti = d["ties"]
                    for c in list(ti):
                        ti[c] *= 1 - 1 / 480
                        if ti[c] < 50:
                            del ti[c]

    def _latlng_of(self, code):
        """A country's middle (latitude, longitude), from world/base_nations.json."""
        self.nuke_lat(code)
        v = self._latlng.get(code) or [0, 0]
        if isinstance(v, str):
            try:
                v = json.loads(v)
            except ValueError:
                v = [0, 0]
        return [float(v[0]), float(v[1])]

    def ties_seed(self):
        """Each country's emigrants by where they live: UN DESA International Migrant Stock 2024 (CC BY 3.0 IGO)."""
        if not hasattr(self, "_ties"):
            self._ties, self._ties_pop = {}, {}
            try:
                for n in json.load(open(wfile("base_nations.json"), encoding="utf-8"))["nations"]:
                    self._ties_pop[n["iso3"]] = float(n["pop"] or 0) or None      # each place's people at the count
                yrs = json.load(open(wfile("migrant_stock_pairs.json"), encoding="utf-8"))["years"]
                code = {int(n["num"]): n["code"] for n in self.w["nations"].values() if str(n.get("num") or "").isdigit()}
                for dn, on, m in yrs["2024"]:
                    d, o = code.get(dn), code.get(on)
                    if d and o and d != o:
                        self._ties.setdefault(o, {})[d] = float(m)
                for o, t in self._ties.items():                  # the 60 biggest communities: the rest rounds to nothing
                    self._ties[o] = dict(sorted(t.items(), key=lambda kv: -kv[1])[:60])
            except Exception:
                self._ties = {}
        return self._ties

    def fit_migration(self):
        """Once a simulated year: how the world's net migration by country compares with the real figures.
        Scored on the countries people really leave (real net migration below zero), because that's the
        simulation's own judgement; where they arrive leans on the real figures, so scoring it would flatter."""
        live = [n for n in self.w["nations"].values() if n["last"]]
        pts = []
        for n in live:
            n["mig_last"] = round(n.get("mig_year", 0.0) / max(1.0, n["pop"]) * 1000, 2)     # per 1,000 people a year
            if n.get("netmig_real") is not None and n["netmig_real"] < 0:
                pts.append((n["mig_last"], n["netmig_real"] / max(1.0, n["pop"]) * 1000))
            n["mig_year"] = 0.0
        if len(pts) < 15:
            return
        mx, my = sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)
        sxy = sum((a - mx) * (b - my) for a, b in pts); sxx = sum((a - mx) ** 2 for a, _ in pts); syy = sum((b - my) ** 2 for _, b in pts)
        rank = lambda v: {i: r for r, i in enumerate(sorted(range(len(v)), key=lambda j: v[j]))}
        ra, rb = rank([p[0] for p in pts]), rank([p[1] for p in pts])
        nn = len(pts)
        rho = 1 - 6 * sum((ra[i] - rb[i]) ** 2 for i in range(nn)) / (nn * (nn * nn - 1))
        self.w["mig_fit"] = dict(r=round(sxy / math.sqrt(sxx * syy), 3) if sxx > 0 and syy > 0 else None, rank=round(rho, 3), n=nn)

    def good_news(self, rnd, live, dz, say):
        """Things going right: reforms, clean-ups, booms, debt relief, sanctions lifted, rivals making up (see GOOD_PER_YEAR)."""
        def draw(kind, weight, eligible):
            cand = [(n, weight(n)) for n in live if eligible(n)]
            tot = sum(w for _, w in cand) or 1
            return [n for n, w in cand if rnd.random() < monthly(GOOD_PER_YEAR[kind] * w / tot)]
        def mark(n, kind):
            n.setdefault("good", {})[kind] = GOOD_EFFECT[kind][0]
        calm = lambda n: not n["conflict"] and not n["coup_recent"]
        fresh = lambda kind: (lambda n: calm(n) and not (n.get("good") or {}).get(kind))
        free = {"dem": 1.5, "hyb": 0.8, "aut": 0.35, "mil": 0.2}
        # social reforms: likelier in freer countries, and after people have protested for them
        room = lambda n, cost=0.5: (n.get("fiscal") or {}).get("bal", -3) - cost >= -FISCAL["max_deficit"] and \
            (n.get("fiscal") or {}).get("debt", 50) <= debt_limit(n)
        # social reforms: likelier in freer countries, after people have protested for them, and when there's money
        for n in draw("reform", lambda n: free[n["gov"]] * (2.0 if n["protests"] else 1.0) * (0.5 + n["stab"]) * (1.0 if room(n) else 0.6)
                      * math.exp(REFORM_GRIEF * self.dip(n)),
                      fresh("reform")):
            mark(n, "reform"); n["stab"] += 0.02
            done = n.setdefault("reforms", {})
            fits = [x for x in REFORMS if x[0] not in done and n["code"] not in TERRITORIES
                    and (x[0] != "land_reform" or (((n.get("life") or {}).get("gini") or 0) > 40 and ((n.get("life") or {}).get("urban") or 100) < 60))]
            if not fits:
                continue
            key, what, cost = rnd.choice(fits)
            done[key] = self.w["epoch"]
            f = n.get("fiscal")
            how = ""
            if f and cost > 0:
                if room(n, cost):
                    f["rev"] = round(f["rev"] + cost, 2)          # paid for: taxes rise to cover it
                    how = "; it's paid for in the budget"
                else:
                    f["unf"] = round(f["unf"] + cost, 2)          # not paid for: borrowed, year after year
                    how = (" with borrowed money, adding to a national debt of %d%% of GDP" % f["debt"] if f["debt"] >= 1
                           else " with borrowed money; the government goes into debt")
            say(n, "REFORM", f"{cap(the(n['name']))} {what}{how}.")
        for n in draw("anticorruption", lambda n: (0.5 + n["stab"]) * (1.5 if n["turnover"] else 1.0), fresh("anticorruption")):
            mark(n, "anticorruption"); n["stab"] += 0.04
            if n.get("fiscal"):                          # less theft: more of the taxes reach the treasury
                n["fiscal"]["rev"] = round(n["fiscal"]["rev"] + 0.5, 2); n["fiscal"]["usual"] = round(n["fiscal"]["usual"] + 0.5, 2)
            say(n, "REFORM", f"A sweeping anti-corruption drive in {the(n['name'])} brings senior officials to court and opens up public contracts.")
        for n in draw("boom", lambda n: (0.3 + n["stab"]) * (0.5 + (1 - n.get("rich", 0.5))), fresh("boom")):
            mark(n, "boom")
            ec = n.get("econ")
            if ec:
                ec["growth"] = round(min(15.0, ec["growth"] + rnd.uniform(1.0, 2.5)), 2)
            say(n, "BOOM", f"{cap(the(n['name']))}'s economy booms: new factories and investment bring jobs, and wages rise.")
        for n in draw("relief", lambda n: max(0.05, n["feat"]["pov"]), fresh("relief")):
            mark(n, "relief")
            if n.get("fiscal"):
                n["fiscal"]["debt"] = round(n["fiscal"]["debt"] * 0.6, 1)
            say(n, "RELIEF", f"Lenders forgive much of {the(n['name'])}'s foreign debt; the money goes to schools and clinics instead.")
        for n in draw("lift", lambda n: n["stab"] + (1.0 if n["turnover"] else 0.0), lambda n: n.get("sanctions", 0) > 1 and calm(n)):
            n["sanctions"] = 0; n["stab"] += 0.03
            say(n, "LIFT", f"After talks, sanctions on {the(n['name'])} are lifted early; trade and investment begin to return.")
        for n in draw("rapprochement", lambda n: 1.0, lambda n: n["standoff"] > 0):
            n["standoff"] = 0; mark(n, "rapprochement")
            say(n, "RAPPROCHEMENT", f"Leaders in {the(n['name'])} and its rival meet and agree to pull troops back from the border.")
        for n in draw("health", lambda n: max(0.05, 0.3 + n["feat"]["pov"]), fresh("health")):
            mark(n, "health")
            say(n, "HEALTH", f"In {the(n['name'])}, {rnd.choice(HEALTH)}.")
        for n in draw("tech", lambda n: max(0.05, 0.3 + n["feat"]["pov"]), fresh("tech")):
            mark(n, "tech")
            ec = n.get("econ")
            if ec:
                ec["usual"] = round(min(8.0, ec["usual"] + 0.2), 2)
            say(n, "TECH", f"In {the(n['name'])}, {rnd.choice(TECH)}.")

    # ------------------------------------------------------------------ technology (see TECH_RATE)
    def un_need(self, n):
        """How much a country needs outside help: war (by how much of the country it reaches), a nuclear strike on or by
        it, refugees arriving, runaway prices, a collapse in happiness from where it started."""
        need = 0.0
        if n["conflict"]:
            need += 2.0 * CONFLICT_WEIGHT[n.get("conflict_level", 1)] * (0.3 + 0.7 * self.reach(n))
        for war in self.w.get("nuclear", []):
            if n["code"] in war["sides"][0] + war["sides"][1] and self.w["epoch"] - war["epoch"] < 36:
                need += 1.5
            need += 3.0 * (war.get("displaced") or {}).get(n["code"], 0.0) / max(1.0, n["pop"]) * 100
        need += min(1.5, n.get("refugees_in", 0.0) * 150)
        need += min(1.0, max(0.0, (n.get("econ") or {}).get("infl", 0.0) - 20) / 60)
        if n.get("damage", 0) > 0.02:
            need += min(1.0, n["damage"] * 5)
        if n.get("last") and n["stats"].get("happiness") is not None:
            need += max(0.0, n["stats"]["happiness"] - n["last"]["happy"] - 0.5)
        return need * (1.5 - min(1.0, n.get("rich", 0.5)))        # poorer countries have less to fall back on

    def un_month(self, e, live, say):
        """The United Nations (see UN). Its own random numbers, so the rest of the month is unchanged."""
        rnd = random.Random(self.w["seed"] * 49979687 + e)
        U = self.w.setdefault("un", dict(missions=[], appeals=0))
        shielded = lambda n: n["code"] in UN_P5 or any(n["code"] in v for v in UN_SHIELD.values())
        for n in live:
            for k in ("un_aid", "un_pk"):
                if n.get(k, 0) > 0:
                    n[k] -= 1
        # humanitarian appeals: the neediest first
        need = sorted(((self.un_need(n), n) for n in live), key=lambda x: (not x[1].get("spotlight"), -x[0]))
        active = sum(1 for n in live if n.get("un_aid", 0) > 0)
        told = 0                                                      # headlines for the three neediest new appeals a month
        for v, n in need:
            if v < UN["need"]:
                continue                                              # (spotlit countries come first, so keep looking)
            if n.get("un_aid", 0) > 0:
                if n["un_aid"] <= 1:
                    n["un_aid"] = 12                                  # still in need: the appeal is renewed quietly
                continue
            if active >= UN["appeals"] and not n.get("spotlight"):
                break
            n["un_aid"] = 12; active += 1
            told += 1
            if told > 3:
                continue
            what = ("for the families caught up in the fighting" if n["conflict"] else
                    "for the refugees it is sheltering" if n.get("refugees_in", 0) > 0.002 else
                    "as prices run out of control" if (n.get("econ") or {}).get("infl", 0) > 20 else "for the hardest-hit families")
            say(n, "UN", f"The United Nations launches an emergency appeal for {the(n['name'])} {what}; food and medical teams arrive.")
        # envoys to wars
        for n in live:
            if n["conflict"] and not n.get("mediation") and rnd.random() < monthly(UN["spot_envoys_per_year"] if n.get("spotlight") else UN["envoys_per_year"]):
                n["mediation"] = 12
                foes = [N_["name"] for c in n.get("conflict_with") or [] for N_ in [self.w["nations"].get(c)] if N_]
                say(n, "UN", f"The UN Secretary-General names a special envoy for {the(n['name'])}"
                             + (f" and {the(foes[0])}" if foes else "") + "; talks on a ceasefire begin.")
        # peacekeeping: the Security Council
        nmiss = sum(1 for n in live if n.get("un_pk", 0) > 0)
        if nmiss < UN["missions"] and rnd.random() < monthly(UN["missions_per_year"]):
            cands = [((self.un_need(n) + (1.0 if n["conflict"] else 0.5)) * (UN["spot_pk"] if n.get("spotlight") else 1.0), n) for n in live if not n.get("un_pk")
                     and (n["conflict"] or (n.get("peace_since") is not None and e - n["peace_since"] < 24))]
            if cands:
                tot = sum(w for w, _ in cands); x = rnd.random() * tot
                for w, n in cands:
                    x -= w
                    if x <= 0:
                        break
                sides = [n] + [self.w["nations"][c] for c in (n.get("conflict_with") or []) if c in self.w["nations"]]
                block = next((m for m in sides if shielded(m)), None)
                if block:
                    who = block["code"] if block["code"] in UN_P5 else next(p for p, v in UN_SHIELD.items() if block["code"] in v)
                    say(n, "UN", f"A Security Council resolution to send peacekeepers to {the(n['name'])} fails: {the(self.w['nations'][who]['name'])} uses its veto.")
                else:
                    n["un_pk"] = rnd.randint(*UN["pk_months"])
                    say(n, "UN", f"The UN Security Council votes to send peacekeepers to {the(n['name'])}"
                                 + (" to hold the ceasefire." if not n["conflict"] else " to protect civilians and back the talks."))
        # a nuclear strike this month: emergency sessions, envoys to both sides
        for war in self.w.get("nuclear", []):
            if e - war["epoch"] <= 1 and not war.get("un"):
                war["un"] = True
                a = self.w["nations"].get(war["sides"][0][0]); b = self.w["nations"].get(war["sides"][1][0])
                if a and b:
                    for m in (a, b):
                        m["mediation"] = 12
                    say(a, "UN", f"The UN Security Council and General Assembly meet in emergency session after the nuclear strike; "
                                 f"envoys fly to {the(a['name'])} and {the(b['name'])} to press for a ceasefire.")

    def ubi_month(self, e, live, say):
        """Universal basic income (see UBI). Its own random numbers, so the rest of the month is unchanged."""
        rnd = random.Random(self.w["seed"] * 86028121 + e)
        for n in live:
            u = n.get("ubi")
            if not u:
                continue
            p = monthly(UBI["repeal_per_year"]) + (monthly(UBI["repeal_austerity"]) if n.get("austerity", 0) > 0 else 0.0)
            if rnd.random() < p:
                n["ubi"] = None
                yrs = max(1, (e - u["since"]) // 12)
                say(n, "UBI", f"{cap(the(n['name']))} ends its basic income after {yrs} year{'s' if yrs != 1 else ''}"
                              + (", one of the cuts in its bailout deal." if n.get("austerity", 0) > 0 else ", saying the tax that pays for it is too high."))
        if rnd.random() >= monthly(UBI["per_year"]):
            return
        gov = dict(dem=1.0, hyb=0.4, aut=0.15, mil=0.05)
        cands = [(n, gov[n["gov"]] * (0.5 + n.get("rich", 0.5)) * max(0.05, n["stab"]) ** 2 * (0.5 + ((n.get("life") or {}).get("gini") or 36) / 40)
                  * (1 + 30 * ((n.get("tech") or {}).get("gap", 0.0) or 0.0) / 100) * (0.2 if n["conflict"] else 1.0))
                 for n in live if not n.get("ubi") and n["code"] not in TERRITORIES]
        tot = sum(w for _, w in cands)
        if tot <= 0:
            return
        x = rnd.random() * tot
        for n, w in cands:
            x -= w
            if x <= 0:
                break
        t = round(rnd.uniform(*UBI["size"]), 3)
        gdp = (n.get("life") or {}).get("gdp") or n["stats"].get("gdp") or 10000
        n["ubi"] = dict(t=t, since=e)
        say(n, "UBI", f"{cap(the(n['name']))} passes a universal basic income: every adult gets the same payment each month, "
                      f"about {int(round(t * 100))}% of the average income, paid for by a flat {int(round(t * 100))}% tax on all income.")

    def laws_month(self, e, live, say):
        """Immigration and asylum laws (see LAW_PER_YEAR). Its own random numbers, so the rest of the month is unchanged."""
        rnd = random.Random(self.w["seed"] * 32452843 + e)
        for n in live:
            n["arrived"] = n.get("arrived", 0.0) * 0.92      # newcomers lately, as a share of the people (about a year's memory)
        if not live:
            return
        stress = lambda n: (n.get("last") or {}).get("stress", 0.0)
        ms = sum(stress(n) for n in live) / len(live)

        def pick(weight):
            ws = [(n, max(0.0, weight(n))) for n in live]
            tot = sum(w for _, w in ws)
            if tot <= 0:
                return None
            x = rnd.random() * tot
            for n, w in ws:
                x -= w
                if x <= 0:
                    return n
            return ws[-1][0]
        old = lambda n: float((self.raw_nations().get(n["code"]) or {}).get("old") or 8)
        for which in ("migrants", "asylum"):
            key = "law_" + which
            for _ in range(this_month(rnd, LAW_PER_YEAR["tighten"])):
                n = pick(lambda n: math.sqrt(n["pop"] / 1e6) * (0.2 + 200 * n.get("arrived", 0.0)) * math.exp(2 * (stress(n) - ms))
                         * (0.0 if n.get(key, 1.0) <= LAW_RANGE[0] else 1.0))
                if n:
                    n[key] = round(max(LAW_RANGE[0], n.get(key, 1.0) * LAW_STEP), 3)
                    say(n, "LAW", rnd.choice([f"{cap(the(n['name']))} tightens its immigration law: fewer work visas and stricter checks on new arrivals.",
                                              f"{cap(the(n['name']))} passes a stricter immigration law after a year of rising arrivals."]
                                             if which == "migrants" else
                                             [f"{cap(the(n['name']))} tightens its asylum rules; fewer people fleeing war will be let in.",
                                              f"{cap(the(n['name']))} passes a law to slow asylum claims at its borders."]))
            for _ in range(this_month(rnd, LAW_PER_YEAR["loosen"])):
                n = pick(lambda n: math.sqrt(n["pop"] / 1e6) * old(n) / 10 * math.exp(-2 * (stress(n) - ms))
                         / (1 + 200 * n.get("arrived", 0.0)) * (0.0 if n.get(key, 1.0) >= LAW_RANGE[1] else 1.0))
                if n:
                    n[key] = round(min(LAW_RANGE[1], n.get(key, 1.0) / LAW_STEP), 3)
                    say(n, "LAW", rnd.choice([f"{cap(the(n['name']))} opens more work visas to fill jobs as its workforce ages.",
                                              f"{cap(the(n['name']))} eases its immigration law, making it simpler to come and work."]
                                             if which == "migrants" else
                                             [f"{cap(the(n['name']))} agrees to take in more people fleeing war.",
                                              f"{cap(the(n['name']))} widens its asylum law and expands refugee resettlement."]))

    def tech_month(self, e, live, say):
        """Automation, social platforms and hacking: each country's technology moves on a little each month, and now and
        then something happens. Its own random numbers, so the rest of the world's month is unchanged."""
        rnd = random.Random(self.w["seed"] * 15485863 + e)
        for n in live:
            L = n.get("life") or {}
            t = n.get("tech")
            if t is None:                                # where it starts: from internet use and income
                net = (L.get("net") or 50) / 100
                gdp = L.get("gdp") or (n["stats"].get("gdp") or 5000)
                t = n["tech"] = dict(level=round(min(0.6, 0.05 + 0.25 * net + 0.06 * math.log10(max(500, gdp) / 500)), 3),
                                     social=round(min(0.95, SOCIAL_SHARE * net), 3), gap=0.0, hack=0, rumour=0)
            ready = max(0.15, min(1.0, math.log10(max(1000, L.get("gdp") or 5000) / 1000) / 1.3))   # some industry to automate
            step = TECH_RATE["automation"] * ready / 12 * (1 - t["level"])
            if n["conflict"]:
                step *= 1 - 0.7 * self.war_share(n)
            if not TECH_ON["automation"]:
                step = 0.0
            t["level"] = round(min(0.98, t["level"] + step), 5)
            # jobs: automation takes some (more where factory work is a big share), retraining brings people back
            factory = 0.25 + 0.5 * min(1.0, (L.get("urban") or 50) / 100) * 0.5
            lost = TRAJECTORY * AUTO_JOBS * step * factory
            back = t["gap"] * AUTO_REHIRE if TECH_ON["automation"] else 0.0
            t["gap"] = round(max(0.0, t["gap"] + lost - back), 4)
            if L.get("unemp") is not None:
                L["unemp"] = round(min(40.0, max(1.0, L["unemp"] + lost - back)), 3)
            # social media follows internet use
            t["social"] = round(min(0.95, t["social"] + (SOCIAL_SHARE * (L.get("net") or 50) / 100 - t["social"]) / 24), 4)
            for k in ("hack", "rumour"):
                if t.get(k, 0) > 0:
                    t[k] -= 1
        if not live:
            return
        conn = lambda n: (n.get("tech") or {}).get("social", 0.3) * (n["pop"] ** 0.4)
        def times(per_year):                             # how many this month: a count, not a yes/no (rates above 1 a year)
            k, x, lim = 0, rnd.random(), math.exp(-per_year / 12)
            while x > lim:
                k += 1; x *= rnd.random()
            return k
        def pick(weight):
            tot = sum(weight(n) for n in live) or 1
            r = rnd.random() * tot
            for n in live:
                r -= weight(n)
                if r <= 0:
                    return n
            return live[-1]
        for _ in range(times(TECH_PER_YEAR["hack"]) if TECH_ON["hack"] else 0):
            n = pick(lambda n: conn(n) * (1.0 + n["tech"]["level"]))
            what, text, months, stress, growth = rnd.choice(HACKS)
            n["tech"].update(hack=months, hack_stress=stress)
            ec = n.get("econ")
            if ec and growth:
                ec["growth"] = round(ec["growth"] - growth, 2)
            if what == "election":
                n["stab"] -= 0.03
            say(n, "HACK", cap(text.format(the=the(n["name"]))) + ".")
        for _ in range(times(TECH_PER_YEAR["platform"]) if TECH_ON["social"] else 0):
            n = pick(lambda n: conn(n) * (1.5 - n["tech"]["social"]))
            name = rnd.choice(PLATFORM_A)
            n["tech"]["social"] = round(min(0.95, n["tech"]["social"] + 0.05), 4)
            say(n, "SOCIAL", f"A new social app, {name}, takes off in {the(n['name'])}: millions sign up in weeks (an invented platform in the simulated world).")
        for _ in range(times(TECH_PER_YEAR["rumour"]) if TECH_ON["social"] else 0):
            n = pick(lambda n: conn(n) * (2.0 if n["protests"] or n["conflict"] else 1.0))
            n["tech"]["rumour"] = 3
            say(n, "SOCIAL", f"A wave of rumours and angry posts spreads across social media in {the(n['name'])}; fact-checkers can't keep up.")
        for _ in range(times(TECH_PER_YEAR["automation_wave"]) if TECH_ON["automation"] else 0):
            n = pick(lambda n: n["tech"]["level"] * (n["pop"] ** 0.5))
            jolt = round(0.1 + rnd.random() * 0.2, 2)
            n["tech"]["gap"] = round(n["tech"]["gap"] + jolt, 4)
            L = n.get("life") or {}
            if L.get("unemp") is not None:
                L["unemp"] = round(min(40.0, L["unemp"] + jolt), 3)
            ec = n.get("econ")
            if ec:
                ec["usual"] = round(min(8.0, ec["usual"] + 0.1), 2)
            say(n, "AUTOMATION", f"In {the(n['name'])}, {rnd.choice(AUTO_WHAT)}; output rises, but thousands of workers need new jobs.")

    # ------------------------------------------------------------------ war damage and rebuilding (see DAMAGE_M)
    def war_damage(self, live, e, say):
        N = self.w["nations"]
        for n in live:
            dmg = n.get("damage", 0.0)
            if n["conflict"]:
                lv = n.get("conflict_level", 1)
                share = 1.0 if lv == 2 else self.reach(n)
                n["damage"] = min(DAMAGE_MAX, dmg + DAMAGE_M[lv] * share * (1 - dmg / DAMAGE_MAX))
                n["rebuild_rate"] = 0.0
                continue
            # refugees coming home: the most one to three years after the fighting stops, then a trickle
            ab = n.get("abroad")
            if ab and n.get("peace_since") is not None:
                k = e - n["peace_since"]
                r = RETURN_M[0] if k < 12 else RETURN_M[1] if k < 36 else RETURN_M[2]
                back = 0.0
                for c, v in list(ab.items()):
                    m = N.get(c)
                    go = min(v * r, m["pop"] * 0.02) if m else 0.0
                    if m:
                        m["pop"] -= go
                    back += go
                    ab[c] = v - go
                    if ab[c] < 100:
                        del ab[c]
                n["pop"] += back
                if k == 24 and back > 0:
                    say(n, "PEACE", f"Refugees are returning to {the(n['name'])}: about {back * 12 / 1e3:,.0f} thousand a year are coming home as rebuilding goes on.")
            if dmg <= 0.005:
                if dmg > 0:
                    n["damage"] = 0.0; n["rebuild_rate"] = 0.0
                    if n.get("peace_since") is not None:
                        say(n, "REBUILD", f"Rebuilding in {the(n['name'])} is largely complete, {max(1, (e - n['peace_since']) // 12)} years after the fighting stopped.")
                continue
            k = e - (n.get("peace_since") if n.get("peace_since") is not None else e)
            rate = REBUILD_M * (2.0 if 36 <= k < 120 else 1.0) * (1.5 if n.get("aid", 0) > 0 else 1.0) * (0.5 + n["stab"])
            n["rebuild_rate"] = rate
            n["damage"] = dmg * (1 - rate)
            if k == 1 and dmg > 0.05:
                say(n, "REBUILD", f"Rebuilding begins in {the(n['name'])}: about {dmg * 100:.0f}% of homes, roads and power lines were destroyed or damaged in the fighting.")

    # ------------------------------------------------------------------ nuclear war (see NUCLEAR_STATES)
    def nuke_lat(self, c):
        if not hasattr(self, "_latlng"):
            try:
                self._latlng = {x["iso3"]: x.get("latlng") or [0, 0] for x in json.load(open(wfile("base_nations.json"), encoding="utf-8"))["nations"]}
            except (OSError, ValueError, KeyError):
                self._latlng = {}
        return (self._latlng.get(c) or [0, 0])[0]

    def nuclear_month(self, live, e, say):
        """This month's chance of nuclear use, and the months after one: direct deaths, then the cold, dark years and
        their famine everywhere (see NUKE_RUNGS). Its own random numbers, so the rest of the world's month is unchanged."""
        W, N = self.w, self.w["nations"]
        rnd = random.Random(W["seed"] * 104729 + e)
        L = {n["code"] for n in live}
        # ---- the aftermath of earlier wars: famine month by month, and the sky clearing
        for war in W.get("nuclear", []):
            k = e - war["epoch"]
            if not war.get("famine_left") or k <= 0 or k > war["months"]:
                continue
            m = war["months"]
            f = k * math.exp(-3.0 * k / m)                      # rises over the first third, then eases
            norm = sum(j * math.exp(-3.0 * j / m) for j in range(1, m + 1))
            for c, tot in war["famine_left"].items():
                if c in N:
                    d = min(N[c]["pop"] * 0.05, tot * f / norm)
                    N[c]["pop"] = max(1000.0, N[c]["pop"] - d)
            if k == m:
                say(None, "NUCLEAR", f"The skies have largely cleared, {m // 12} years after the nuclear war of {war['date']}; harvests are recovering.")
        # ---- this month's risk
        hazard = NUKE_PER_YEAR["background"]
        pairs = []
        for a, b in NUKE_RIVALS:
            if a in L and b in L:
                pairs.append((a, b, NUKE_PER_YEAR["background"] / len(NUKE_RIVALS)))
        seen = set()
        for n in live:
            for o in n.get("conflict_with") or []:
                key = tuple(sorted((n["code"], o)))
                if key in seen or o not in L:
                    continue
                seen.add(key)
                both = n["code"] in NUCLEAR_STATES and o in NUCLEAR_STATES
                one = n["code"] in NUCLEAR_STATES or o in NUCLEAR_STATES
                # a war with a NATO member is a war with NATO's nuclear powers
                nato = (n["code"] == "RUS" and o in NATO) or (o == "RUS" and n["code"] in NATO)
                if both or nato:
                    pairs.append((key[0], key[1], NUKE_PER_YEAR["war_nuclear"]))
                elif one:                                       # the side with the weapons is the one that could use them
                    user, other = (n["code"], o) if n["code"] in NUCLEAR_STATES else (o, n["code"])
                    pairs.append((user, other, NUKE_PER_YEAR["war"]))
            if n["code"] in NUCLEAR_STATES and n.get("standoff", 0) > 0:
                for b in n["borders"]:
                    if b in NUCLEAR_STATES and b in L and N[b].get("standoff", 0) > 0 and n["code"] < b:
                        pairs.append((n["code"], b, NUKE_PER_YEAR["standoff"]))
        for a, b, py in pairs:
            if rnd.random() >= monthly(py):
                continue
            self.nuclear_war(a, b, e, rnd, say)
            break                                               # at most one a month

    def nuclear_war(self, a, b, e, rnd, say):
        W, N = self.w, self.w["nations"]
        x = rnd.random()
        rung = NUKE_RUNGS[-1]
        acc = 0.0
        for r in NUKE_RUNGS:
            acc += r["p"]
            if x < acc:
                rung = r; break
        us_ru = {a, b} == {"USA", "RUS"} or ("RUS" in (a, b) and (({a, b} - {"RUS"}) & NATO))
        if b not in NUCLEAR_STATES and not us_ru:
            rung = NUKE_RUNGS[0]                                # against a country without them: a tactical strike, no exchange
        if rung["name"] == "full" and not us_ru:
            rung = NUKE_RUNGS[2]                                # only the US and Russia hold enough for the largest war
        # who's in it: the two sides, and with Russia against NATO, NATO's nuclear powers and NATO itself
        side_a, side_b = {a}, {b}
        if us_ru and rung["tg"] >= 47:
            ru, west = ("RUS", ({a, b} - {"RUS"}))
            side_a, side_b = {ru}, ({"USA", "GBR", "FRA"} | west) & set(N)
        belligerents = [c for c in side_a | side_b if c in N]
        targets, displaced = self.nuke_targets(rung, a, b, side_a, side_b, rnd)
        direct = rung["direct"] if not isinstance(rung["direct"], tuple) else rnd.uniform(*rung["direct"])
        if rung["name"] == "tactical":
            hit = [b] if b in N else belligerents                   # one or a few weapons, on the other side's forces
        else:
            hit = belligerents
        pops = sum(N[c]["pop"] for c in hit) or 1
        for c in hit:
            N[c]["pop"] = max(1000.0, N[c]["pop"] - min(N[c]["pop"] * 0.6, direct * N[c]["pop"] / pops))
        for c in belligerents:
            n = N[c]
            if not n["conflict"]:
                n.update(conflict_civil=False, conflict_groups=[], conflict_with=[])
            n.update(conflict=True, conflict_since=n.get("conflict_since") or e, conflict_level=2); n["stab"] = max(0.0, n["stab"] - 0.3)
            others = (side_b if c in side_a else side_a)
            n["conflict_with"] = sorted(set(n.get("conflict_with") or []) | (others & set(N)))
        war = dict(epoch=e, date=self.date(e), sides=[sorted(side_a), sorted(side_b)], rung=rung["name"], tg=rung["tg"],
                   direct=round(direct), months=rung["months"], targets=targets,
                   displaced={c: round(v) for c, v in displaced.items()})
        if rung["famine"]:
            ws = {}
            for c, n in N.items():
                if not n.get("last"):
                    continue
                lat = self.nuke_lat(c)
                band = 1.3 if lat > 30 else 0.55 if lat < -20 else 1.0
                ws[c] = n["pop"] * (1.0 + 0.8 * max(0.0, n["feat"].get("pov", 0.0))) * band
            tot = sum(ws.values()) or 1
            war["famine_left"] = {c: rung["famine"] * w / tot for c, w in ws.items()}
        W.setdefault("nuclear", []).append(war)
        def names(cs):
            cs = [c for c in sorted(cs) if c in N]
            if len(cs) <= 3:
                ns = [the(N[c]["name"]) for c in cs]
                return ns[0] if len(ns) == 1 else ", ".join(ns[:-1]) + " and " + ns[-1]
            lead = "USA" if "USA" in cs else cs[0]
            return f"{the(N[lead]['name'])} and its NATO allies" if lead == "USA" else f"{the(N[lead]['name'])} and its allies"
        A, B = names(side_a), names(side_b)
        if rung["name"] == "tactical":
            say(N[a], "NUCLEAR", f"A nuclear weapon is used: {A} strikes {B}'s forces. About {direct / 1e3:,.0f} thousand people are killed; the world holds its breath.")
        elif rung["name"] == "limited":
            say(N[a], "NUCLEAR", f"Nuclear war between {A} and {B}: about 100 weapons fall on cities in a week. Some {direct / 1e6:,.0f} million die at once; smoke spreads around the world, and failing harvests will bring famine for two years.")
        elif rung["name"] == "regional":
            say(N[a], "NUCLEAR", f"Nuclear war between {A} and {B}: hundreds of weapons strike cities. About {direct / 1e6:,.0f} million die at once; smoke darkens the whole planet, and years of cold and famine follow everywhere.")
        else:
            say(N[a], "NUCLEAR", f"Full-scale nuclear war between {A} and {B}. Some {direct / 1e6:,.0f} million die in the first days; a nuclear winter settles over the world, and the famine that follows will last years.")

    def nuke_town_list(self):
        """Every town of 5,000+ with its country (world/local.json), biggest first, for picking targets."""
        if not hasattr(self, "_nuke_towns"):
            T = {}
            try:
                for t in json.load(open(wfile("local.json"), encoding="utf-8"))["towns"]:
                    if t[4]:
                        T.setdefault(t[4], []).append((t[1], t[2], t[3], t[0]))
            except (OSError, ValueError, KeyError):
                pass
            self._nuke_towns = {c: sorted(v, key=lambda x: -x[2]) for c, v in T.items()}
        return self._nuke_towns

    @staticmethod
    def km(a, b):
        la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
        h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
        return 12742 * math.asin(min(1.0, math.sqrt(h)))

    def capital_of(self, c):
        """The country's capital among its towns (world/capitals.json, matched by name), or None."""
        if not hasattr(self, "_capitals"):
            try:
                d = json.load(open(wfile("capitals.json"), encoding="utf-8"))
                al = d.get("also", {})
                self._capitals = {k: al.get(v, v) for k, v in d["capitals"].items()}
            except (OSError, ValueError, KeyError):
                self._capitals = {}
        name = self._capitals.get(c)
        if not name:
            return None
        import unicodedata
        flat = lambda x: "".join(ch for ch in unicodedata.normalize("NFKD", x.lower()) if ch.isalnum())
        want = flat(name)
        for t in self.nuke_town_list().get(c, []):
            if flat(t[3]) == want:
                return t
        return None

    def nuke_targets(self, rung, a, b, side_a, side_b, rnd):
        """Targets [[lat, lon, blast km, fallout km, town], ...] and, by country, how many people the fallout rings
        drive from their homes (everyone living in a ring around a city that was hit, but not in the city itself)."""
        T, N = self.nuke_town_list(), self.w["nations"]
        out = []
        if rung["name"] == "tactical":
            src = self.nuke_lat(a), (self._latlng.get(a) or [0, 0])[1]
            cand = T.get(b) or []
            if cand:
                t = min(cand, key=lambda t: self.km(src, t))
                out.append([round(t[0], 3), round(t[1], 3), BLAST_KM["tactical"], FALLOUT_KM["tactical"], t[3]])
        else:
            hit = [c for c in (side_a | side_b) if c in N and T.get(c)]
            share = {c: N[c]["pop"] ** 0.5 for c in hit}
            tot = sum(share.values()) or 1
            # strategic weight: the capital (government and command) most of all, then the biggest city (the economy's
            # centre), then every other city by its size; each weapon's city is a weighted draw, so who is hit differs
            # from one war to the next (Efraimidis-Spirakis: the k largest of u^(1/w))
            for c in hit:
                k = max(1, round(rung["targets"] * share[c] / tot))
                cap = self.capital_of(c)
                towns = T[c][:3000]
                def weight(t, i):
                    w = (max(1.0, t[2]) / 1e5) ** 1.5          # big cities far more than small towns
                    if cap is not None and t is cap:
                        w *= 25.0
                    elif i == 0:
                        w *= 5.0
                    return w
                order = sorted(((rnd.random() ** (1.0 / weight(t, i)), t) for i, t in enumerate(towns)), key=lambda x: -x[0])
                for _, t in order:
                    if k <= 0:
                        break
                    if any(self.km((o[0], o[1]), t) < FALLOUT_KM["city"] * 0.6 for o in out):
                        continue                               # one weapon's ring already covers this town
                    out.append([round(t[0], 3), round(t[1], 3), BLAST_KM["city"], FALLOUT_KM["city"], t[3]]); k -= 1
        if not hasattr(self, "_nuke_grid"):                   # towns by 1° cell, for finding the ones near a target
            G = {}
            for c, towns in T.items():
                for t in towns:
                    G.setdefault((math.floor(t[0]), math.floor(t[1])), []).append((c, t))
            self._nuke_grid = G
        displaced, seen = {}, set()
        for o in out:
            span = int(math.ceil(o[3] / 111.0 / max(0.2, math.cos(math.radians(o[0])))))
            for i in range(math.floor(o[0]) - 1, math.floor(o[0]) + 2):
                for j in range(math.floor(o[1]) - span, math.floor(o[1]) + span + 1):
                    for c, t in self._nuke_grid.get((i, ((j + 180) % 360) - 180), []):
                        if id(t) in seen or c not in N:
                            continue
                        d = self.km((o[0], o[1]), t)
                        if d <= o[2]:
                            seen.add(id(t))                       # the destroyed city itself: counted in the deaths
                        elif d <= o[3]:
                            seen.add(id(t)); displaced[c] = displaced.get(c, 0.0) + t[2]
        for c, v in displaced.items():
            N[c]["pop"] = max(1000.0, N[c]["pop"])           # they're alive, just gone from their homes (see nuclear_stress)
        return out, displaced

    def nuclear_public(self):
        """The circles on the globe: each target's destroyed city and its closed fallout ring, as they stand now."""
        with self.lock:
            e, zones = self.w["epoch"], []
            for war in self.w.get("nuclear", []):
                yrs = (e - war["epoch"]) / 12
                if yrs < 0:
                    continue
                k = 1.0 if yrs <= ZONE_YEARS else max(0.0, 1.0 - (yrs - ZONE_YEARS) / 20.0)
                for lat, lon, bk, fk, name in war.get("targets", []):
                    zones.append([lat, lon, bk, round(bk + (fk - bk) * k, 1), name, war["date"], war["rung"]])
            return dict(date=self.date(), zones=zones,
                        source="Simulated. Rungs from Xia et al. 2022 (Nature Food); fallout rings a simple circle, closed for 10 years")

    def nuclear_stress(self, n):
        """The weight of a nuclear war on everyone: fear and grief at once, then the cold, hunger and loss of the famine years."""
        s = 0.0
        e = self.w["epoch"]
        for war in self.w.get("nuclear", []):
            k = e - war["epoch"]
            if k < 0:
                continue
            fear = 0.15 * math.exp(-k / 6.0)                         # the world's shock, fading over months
            gone = (war.get("displaced") or {}).get(n["code"], 0.0) / max(1.0, n["pop"])
            fear += min(0.5, gone * 4.0) * math.exp(-k / 60.0)        # driven from home by the fallout, for years
            inside = n["code"] in war["sides"][0] or n["code"] in war["sides"][1]
            if inside:
                fear += (0.6 if war["rung"] != "tactical" else 0.25) * math.exp(-k / 24.0)
            if war.get("months"):
                cold = math.sqrt(war["tg"] / 150.0) * max(0.0, 1.0 - k / (war["months"] * 1.5))
                share = (war.get("famine_left") or {}).get(n["code"], 0.0) / max(1.0, n["pop"])
                s += 0.5 * cold + min(0.6, share * 3.0) * max(0.0, 1.0 - k / war["months"])
            s += fear
        return min(1.5, s)

    def pressure(self, n):
        p = dict(stress=getattr(self, "hard", {}).get(n["code"], 0.0) - self.health_gain(n), irr=0.0, leave=0.0, kind=0.0)
        ex = (getattr(self, "drivers", None) or {}).get("excl", {}).get(n["code"])
        if ex is not None:                             # people shut out of political power (see DRIVERS)
            p["stress"] += DRIVERS["excl"] * max(-1.0, min(3.0, ex))
        if self.w.get("nuclear"):
            ns = self.nuclear_stress(n)
            p["stress"] += ns; p["leave"] += 1.5 * ns; p["irr"] += 0.4 * ns
        if n["protests"] > 0:
            p["stress"] += 0.05; p["irr"] += 0.6; p["kind"] += 0.05
        if n["crackdown"] > 0:
            p["stress"] += 0.1; p["irr"] += 0.3
        if n["conflict"]:
            lv = n.get("conflict_level", 1)
            k = CONFLICT_WEIGHT[lv] * self.reach(n)
            p["stress"] += 0.35 * k; p["irr"] += 0.8 * k; p["leave"] += 2.0 * k; p["kind"] += 0.25 * k
        en = n.get("enso")
        if en:                                         # drought or floods from El Nino / La Nina (see ENSO_FX)
            hit = self.enso_farm(n) * (en.get("dry", 0) + en.get("flood", 0))
            p["stress"] += ENSO_FX["stress"] * hit; p["leave"] += ENSO_FX["leave"] * hit
        if n["coup_recent"] > 0:
            p["stress"] += 0.12; p["leave"] += 0.5
        if n.get("damage", 0) > 0.005:                 # homes, roads and power still in ruins after the fighting
            p["stress"] += 0.3 * n["damage"]; p["leave"] += 1.0 * n["damage"]
        if n["turnover"] > 0:
            p["stress"] -= 0.03
        if n["standoff"] > 0:
            p["stress"] += 0.03
        if n["refugees_in"] > 0.002:
            p["stress"] += min(0.08, n["refugees_in"] * 10)
        if n.get("migrants_in", 0) > 0.0005:            # many newcomers in one month strain housing and jobs a little
            p["stress"] += min(0.03, n["migrants_in"] * 20)
        if n.get("austerity", 0) > 0:                  # spending cuts after a debt crisis: fewer services, lost jobs
            p["stress"] += 0.04; p["leave"] += 0.15
        for k, m in (n.get("good") or {}).items():    # good news eases things for a while
            if m > 0:
                p["stress"] -= GOOD_RELIEF * GOOD_EFFECT[k][1]; p["leave"] -= GOOD_RELIEF * GOOD_EFFECT[k][2]
        if n.get("aid", 0) > 0:                        # international aid: food, shelter and money ease the hardship
            p["stress"] -= AID_RELIEF["stress"]; p["leave"] -= AID_RELIEF["leave"]
        if n.get("un_aid", 0) > 0:                     # a UN appeal, about half funded (see UN)
            p["stress"] -= UN["funded"] * AID_RELIEF["stress"]; p["leave"] -= UN["funded"] * AID_RELIEF["leave"]
            if n["refugees_in"] > 0.002:
                p["stress"] -= 0.5 * min(0.08, n["refugees_in"] * 10)
        rf = self.reform_fx(n)                         # reforms: healthier lives, and the everyday stress some of them ease
        p["stress"] += rf.get("stress", 0.0) - HAPPY_PUSH.get("life_expectancy", 0.0) * rf.get("hale", 0.0) / LE_SD
        if n.get("ubi"):                               # a basic income: the security of a floor under everyone
            age = self.w["epoch"] - n["ubi"].get("since", self.w["epoch"])       # months it has been paid
            fade = max(0.0, min(1.0, (UBI["relief_gone"] - age) / (UBI["relief_gone"] - UBI["relief_full"])))
            p["stress"] -= UBI["stress"] * n["ubi"]["t"] / 0.15 * fade
        if n.get("un_pk", 0) > 0:                      # peacekeepers: safer roads and markets
            p["stress"] -= UN["pk_stress"]
        if n.get("sanctions", 0) > 0:                  # sanctions: shortages, lost jobs, people looking to leave
            p["stress"] += 0.05; p["leave"] += 0.3
        if n.get("tariff", 0) > 0:
            p["stress"] += 0.012
        t = n.get("tech")
        if t:                                           # technology (see TECH_RATE): social media, a recent hack
            if TECH_ON["social"] and TECH_ON.get("social_effect", True):
                p["irr"] += SOCIAL_IRR * t.get("social", 0.0) * (2.0 if t.get("rumour", 0) > 0 else 1.0)
            if TECH_ON["hack"] and t.get("hack", 0) > 0:
                p["stress"] += t.get("hack_stress", 0.04)
        ec = n.get("econ") or {}
        if ec.get("infl", 0) > 4:                       # rising prices: the cost of living squeezes everyone
            p["stress"] += min(0.12, (ec["infl"] - 4) / 100 * 1.2)
        if ec.get("stag"):
            p["stress"] += 0.03
        if ec.get("growth", 1) < -1:                    # a shrinking economy: lost jobs
            p["stress"] += min(0.06, -ec["growth"] / 100 * 1.5)
        r = (n.get("mkt") or {}).get("r", 0.0)          # a falling market: savings and jobs on the line
        if r < -0.05:
            p["stress"] += min(0.06, -r * 0.3 * (0.3 + 0.7 * n.get("rich", 0.5)))
        return {k: round(v * TRAJECTORY, 4) for k, v in p.items()}

    def job_for(self, worker_id, cap=None):
        """A world piece for this worker (no bigger than `cap` simulated people), or None.
        A piece being spot-checked goes to two different volunteers. Stale assignments go to the next asker."""
        with self.lock:
            now = time.time()
            self.maybe_close(now)
            # with too few volunteers online, a spot check can't find a second device: don't let it hold the month up
            waited = False
            for j in self.jobs.values():
                if (j["status"] != "done" and j["done"] and not {w: t for w, t in j["assigned"].items() if now - t < STALE_SECS}
                        and now - j.get("t_first", now) > CHECK_WAIT):
                    j.update(status="done", result=j["done"][0][1], unchecked=True)
                    waited = True
            if waited:
                self.maybe_close(now)
            order = sorted(self.jobs, key=lambda i: (len(self.jobs[i]["done"]) > 0, i))   # unstarted pieces first
            for i in order:
                j = self.jobs[i]
                if j["status"] == "done":
                    continue
                j["assigned"] = {w: t for w, t in j["assigned"].items() if now - t < STALE_SECS}
                if worker_id in j["assigned"] or any(w == worker_id for w, _ in j["done"]):
                    continue
                if len(j["done"]) + len(j["assigned"]) >= j["need"]:
                    continue
                if cap and self.shard_agents(i) > cap:
                    continue
                if True:
                    j["assigned"][worker_id] = now
                    N = self.w["nations"]
                    sp = self.shard_state_path(i)
                    state = open(sp).read() if os.path.exists(sp) else None
                    payload = dict(nations=[dict(code=c, agents=N[c]["agents"], feat=self.drive(c, N[c]["feat"]), pressure=self.pressure(N[c]))
                                            for c in self.w["shards"][i]],
                                   theta=self.theta, days=EPOCH_DAYS, seed=self.w["seed"] * 1_000_003 + self.w["epoch"] * 1009 + i,
                                   state=state)
                    return dict(id=f"w{self.w['epoch']}.{i}", kind="world", payload=payload)
            return self.detail_for(worker_id, cap, now) or self.recheck_for(worker_id, cap, now)

    def low_done(self):
        return all(x["status"] == "done" for x in self.jobs.values())

    def maybe_close(self, now=None):
        """The month turns once every Low piece is in and the world's pace allows; the finer levels fill the wait."""
        now = now or time.time()
        if self.low_done() and now - self.opened >= self.month_secs:
            self.advance()
            return True
        return False

    def piece_nations(self, k, p):
        return self.w["layers"][k - 1]["pieces"][p]

    def detail_for(self, worker_id, cap, now):
        """The finest detail piece this device can run (its own pieces first: it holds their state)."""
        if not self.djobs:
            return None
        e, D = self.w["epoch"], self.w["detail"]
        best = None
        for (k, p), j in self.djobs.items():
            if j["result"] is not None:
                continue
            j["assigned"] = {w: t for w, t in j["assigned"].items() if now - t < STALE_SECS}
            if j["assigned"]:
                continue
            size = sum(a for _, a in self.piece_nations(k, p))
            if cap and size > cap:
                continue
            rec = D.get(f"{k}.{p}") or {}
            mine = rec.get("holder") == worker_id and rec.get("epoch") == e - 1
            if not mine and rec.get("holder") and rec.get("epoch") == e - 1 and now - self.opened < HOLD_SECS:
                continue                       # its holder may still come for it
            rank = (mine, k, random.Random(self.w["seed"] * 31 + e * 7 + k * 1009 + p).random())   # finest first, then at random
            if best is None or rank > best[0]:
                best = (rank, k, p, mine)
        if not best:
            return None
        _, k, p, mine = best
        self.djobs[(k, p)]["assigned"][worker_id] = now
        N = self.w["nations"]
        nations = [dict(code=code, agents=a, feat=self.drive(code.split("#")[0], self.region_feat(k, code)), pressure=self.region_pressure(k, code))
                   for code, a in self.piece_nations(k, p)]
        payload = dict(nations=nations, theta=self.theta, days=EPOCH_DAYS,
                       seed=self.w["seed"] * 1_000_003 + e * 1009 + 100_000 * k + p, state=None,
                       piece=f"L{k}.{p}", resume=f"L{k}.{p}@{e - 1}" if mine else None, level=LAYERS[k]["name"])
        return dict(id=f"w{e}.L{k}.{p}", kind="world", payload=payload)

    def recheck_for(self, worker_id, cap, now):
        """Nothing left at any level: re-run a finished Low piece as an extra check on whoever ran it."""
        for i, j in self.jobs.items():
            if j["status"] != "done" or (cap and self.shard_agents(i) > cap):
                continue
            if any(w == worker_id for w, _ in j["done"]) or i in self.recheck:
                continue
            self.recheck[i] = (worker_id, now)
            N = self.w["nations"]
            sp = self.shard_state_path(i)
            state = open(sp).read() if os.path.exists(sp) else None
            payload = dict(nations=[dict(code=c, agents=N[c]["agents"], feat=self.drive(c, N[c]["feat"]), pressure=self.pressure(N[c]))
                                    for c in self.w["shards"][i]],
                           theta=self.theta, days=EPOCH_DAYS, seed=self.w["seed"] * 1_000_003 + self.w["epoch"] * 1009 + i,
                           state=state)
            return dict(id=f"w{self.w['epoch']}.{i}", kind="world", payload=payload)
        return None

    def job_agents(self, job_id):
        """How many simulated people a world job had (for kudos)."""
        try:
            parts = job_id[1:].split(".")
            if len(parts) == 3:
                return sum(a for _, a in self.piece_nations(int(parts[1][1:]), int(parts[2])))
            return self.shard_agents(int(parts[1]))
        except Exception:
            return 0

    def adopt(self):
        """Just after a restart the coordinator has forgotten who was working on which piece of this month, so a volunteer
        who finishes a piece it was handed before the restart can still hand it in (for as long as a piece may take)."""
        return time.time() - self.born < STALE_SECS

    def submit_detail(self, worker_id, e, k, p, out):
        if (k, p) not in self.djobs:
            return dict(error="no such piece"), 400
        j = self.djobs[(k, p)]
        if j["result"] is None and worker_id not in j["assigned"] and not j["assigned"] and self.adopt():
            j["assigned"][worker_id] = time.time()
        if j["result"] is not None or worker_id not in j["assigned"]:
            return dict(error="that piece isn't assigned to you (it may have timed out)"), 409
        codes = [c for c, _ in self.piece_nations(k, p)]
        res = (out or {}).get("nations")
        if not isinstance(res, dict) or set(res) != set(codes):
            return dict(error="result rejected: wrong regions"), 400
        for c, v in res.items():
            try:
                ok = (0 <= v["happy"] <= 10 and 0 <= v["civ"] <= 1 and 0 <= v["stress"] <= 3.5 and 0 <= v["irr"] <= 4
                      and 0 <= v["conn"] <= 1.01 and 0 <= v["leave"] <= 366000)   # per 1,000 a year: at most everyone, every day (365,000)
            except (KeyError, TypeError):
                ok = False
            if not ok:
                return dict(error=f"result rejected: numbers for {c} out of range"), 400
        del j["assigned"][worker_id]
        j["result"] = res
        j["by"] = worker_id
        key = f"{k}.{p}"
        rec = self.w["detail"].get(key) or {}
        resumed = bool((out or {}).get("resumed")) and rec.get("holder") == worker_id and rec.get("epoch") == e - 1
        self.w["detail"][key] = dict(holder=worker_id, epoch=e, age=(rec.get("age", 0) + 1) if resumed else 1)
        adv = self.maybe_close()
        return dict(ok=True, month=self.date(e) or "warm-up", world_advanced=adv, level=LAYERS[k]["name"],
                    note=None if resumed else "a fresh start at this level: it counts after a few months on this device"), 200

    def submit_recheck(self, worker_id, i, out):
        """An extra check of a finished Low piece: agreeing earns trust for both, disagreeing costs the checker."""
        mine = self.recheck.get(i)
        if not mine or mine[0] != worker_id:
            return dict(error="that check isn't assigned to you"), 409
        j = self.jobs[i]
        res = (out or {}).get("nations")
        if not isinstance(res, dict) or set(res) != set(self.w["shards"][i]):
            return dict(error="result rejected: wrong nations"), 400
        ok = self.agree(i, j["result"], dict(nations=res))
        first = j["done"][0][0]
        trust = {worker_id: 1, first: 1} if ok else {worker_id: -1}
        return dict(ok=True, month=self.date() or "warm-up", world_advanced=self.maybe_close(), trust=trust,
                    note="checked: matched another volunteer's run" if ok else "didn't match the first run"), 200

    def submit(self, worker_id, job_id, out):
        with self.lock:
            parts = job_id[1:].split(".")
            try:
                if len(parts) == 3:
                    e, k, p = int(parts[0]), int(parts[1][1:]), int(parts[2])
                else:
                    e, i = int(parts[0]), int(parts[1])
            except (ValueError, IndexError):
                return dict(error="bad world job id"), 400
            if e != self.w["epoch"]:
                return dict(error="that month is already finished"), 409
            if len(parts) == 3:
                return self.submit_detail(worker_id, e, k, p, out)
            if i not in self.jobs:
                return dict(error="bad world job id"), 400
            if self.jobs[i]["status"] == "done" and i in self.recheck:
                return self.submit_recheck(worker_id, i, out)
            j = self.jobs[i]
            if (j["status"] != "done" and worker_id not in j["assigned"] and self.adopt() and not any(w == worker_id for w, _ in j["done"])
                    and len(j["done"]) + len(j["assigned"]) < j["need"]):
                j["assigned"][worker_id] = time.time()
            if j["status"] == "done" or worker_id not in j["assigned"]:
                return dict(error="that piece isn't assigned to you (it may have timed out)"), 409
            codes = self.w["shards"][i]
            res = (out or {}).get("nations")
            if not isinstance(res, dict) or set(res) != set(codes):
                return dict(error="result rejected: wrong nations"), 400
            for c, v in res.items():
                try:
                    ok = (0 <= v["happy"] <= 10 and 0 <= v["civ"] <= 1 and 0 <= v["stress"] <= 3.5 and 0 <= v["irr"] <= 4 and 0 <= v["conn"] <= 1.01
                          and 0 <= v["leave"] <= 366000)   # per 1,000 a year: at most everyone, every day (365,000)
                except (KeyError, TypeError):
                    ok = False
                if not ok:
                    return dict(error=f"result rejected: numbers for {c} out of range"), 400
            st = (out or {}).get("state")
            if not isinstance(st, str) or len(st) > 80_000_000:
                return dict(error="result rejected: no state"), 400
            try:
                import torch
                s = WK.unpack_state(st, torch.device("cpu"))
                if s["trait"].numel() != sum(self.w["nations"][c]["agents"] for c in codes):
                    raise ValueError
            except Exception:
                return dict(error="result rejected: state doesn't match the shard"), 400
            del j["assigned"][worker_id]
            j["done"].append((worker_id, dict(nations=res, state=st)))
            j.setdefault("t_first", time.time())
            trust, note = self.settle(i, j)
            done = self.maybe_close()
            return dict(ok=True, month=self.date(e) or "warm-up", world_advanced=done, note=note, trust=trust), 200

    def agree(self, i, a, b):
        """Two runs of the same piece from the same start, with different random draws (and maybe different
        hardware or code: GPU, CPU, a phone's browser): do they tell the same story?"""
        bad = 0
        codes = self.w["shards"][i]
        for c in codes:
            n = max(50, self.w["nations"][c]["agents"])
            x, y = a["nations"][c], b["nations"][c]
            if abs(x["happy"] - y["happy"]) > 0.15 + 6 / math.sqrt(n) or abs(x["civ"] - y["civ"]) > 0.01 + 0.8 / math.sqrt(n):
                bad += 1
        return bad <= max(1, len(codes) // 10)

    def settle(self, i, j):
        """Decide a piece once it has its results. Returns trust changes {worker: +n/-n} and a note."""
        if len(j["done"]) < j["need"]:
            return {}, None
        if j["need"] == 1:
            j.update(status="done", result=j["done"][0][1])
            return {}, None
        runs = j["done"]
        if len(runs) == 2:
            if self.agree(i, runs[0][1], runs[1][1]):
                j.update(status="done", result=runs[0][1])
                return {runs[0][0]: 1, runs[1][0]: 1}, "checked: matched another volunteer's run"
            j["need"] = 3                      # a third volunteer settles it
            return {}, None
        # three runs: keep the one the others agree with; anyone who disagrees with both loses trust
        ok = [k for k in range(3) if sum(self.agree(i, runs[k][1], runs[m][1]) for m in range(3) if m != k) >= 1]
        pick = ok[0] if ok else 0
        j.update(status="done", result=runs[pick][1])
        return {runs[k][0]: (1 if k in ok else -2) for k in range(3)}, None

    # ------------------------------------------------------------------ the month's politics
    def advance(self):
        W, N = self.w, self.w["nations"]
        e = W["epoch"]
        rnd = random.Random(W["seed"] * 7919 + e)
        for i, j in self.jobs.items():
            with open(self.shard_state_path(i) + ".tmp", "w") as f:
                f.write(j["result"]["state"])
            os.replace(self.shard_state_path(i) + ".tmp", self.shard_state_path(i))
            for c, v in j["result"]["nations"].items():
                N[c]["last"] = v
                N[c]["detail"] = 0
        self.apply_detail(N)
        self.anchor_now(N)
        live = [n for n in N.values() if n["last"]]
        if e < W.get("warmup", 0):
            # warming up: the simulated people settle into their country's conditions; nothing happens in the world
            # (no conflicts, elections, markets or migration), and at the end the happiness scale is set once
            W["epoch"] = e + 1
            if W["epoch"] >= W["warmup"]:
                self.set_anchors(N)
                self.fit_happiness()
            self.save()
            self.open_epoch()
            print(f"World: warm-up month {e + 1} of {W['warmup']} done." + (f" Day one: {self.date()}." if self.date() else ""), flush=True)
            return
        wsum = sum(n["pop"] for n in live) or 1
        mean_stress = sum(n["last"]["stress"] * n["pop"] for n in live) / wsum
        mean_unciv = sum((1 - n["last"]["civ"]) * n["pop"] for n in live) / wsum
        mean_irr = sum(n["last"]["irr"] * n["pop"] for n in live) / wsum
        date = self.date(e)
        events = []

        def say(n, kind, text):
            text = text[0].upper() + text[1:]
            events.append([e, date, n["code"] if n else "", n["name"] if n else "", kind, text])

        def draw(kind, weight, eligible):
            """Spread the world's yearly total for this kind of event over nations by risk."""
            cand = [(n, weight(n)) for n in live if eligible(n)]
            tot = sum(w for _, w in cand) or 1
            hits = []
            for n, w in cand:
                if rnd.random() < monthly(PER_YEAR[kind] * w / tot):
                    hits.append(n)
            return hits

        for n in live:                                  # each country's own usual stress: a slow memory
            n["stress_norm"] = NORM_KEEP * n.get("stress_norm", n["last"]["stress"]) + (1 - NORM_KEEP) * n["last"]["stress"]
        own = lambda n: n["last"]["stress"] - n["stress_norm"]
        dz_world = lambda n: n["last"]["stress"] - mean_stress
        dz = (lambda n: (1 - EVENT_OWN) * dz_world(n) + EVENT_OWN * own(n)) if EVENT_OWN else dz_world
        # countdowns
        for n in live:
            for k in ("protests", "crackdown", "coup_recent", "turnover", "standoff"):
                n[k] = max(0, n[k] - 1)
            if n.get("good"):
                n["good"] = {k: m - 1 for k, m in n["good"].items() if m > 1}
            n["stab"] += 0.02 * (0.55 - n["stab"]) - 0.04 * max(0.0, own(n) if STAB_OWN else dz_world(n))
        # protest waves
        for n in draw("protest", lambda n: {"dem": 1.2, "hyb": 1.0, "aut": 0.5, "mil": 0.7}[n["gov"]]
                      * math.exp(3 * dz(n) + 1.5 * (n["last"]["irr"] - mean_irr) + 0.5 * n["feat"]["net"]
                                 + 0.05 * max(0.0, (n.get("econ") or {}).get("infl", 0) - 5)),
                      lambda n: n["protests"] == 0):
            n["protests"] = rnd.randint(1, 6); n["stab"] -= 0.08
            say(n, "PROTEST", f"Mass protests spread through cities in {the(n['name'])} over the cost of living and public services.")
            # how governments answer protests, from the Mass Mobilization data (protests against governments in 162
            # countries, 1990-2020): police break up or arrest protesters in about a quarter of protests even in
            # democracies, and more often the less free the government; deadly force is rare outside autocracies.
            # Tested on half the countries and scored on the other half (see the Model lab); the countries' V-Dem
            # repression scores added nothing on top of the kind of government.
            u = rnd.random()
            if u < CRACK_DEADLY[n["gov"]]:
                n["crackdown"] = 3; n["stab"] -= 0.05
                say(n, "CRACKDOWN", f"Security forces in {the(n['name'])} fire on protesters; there are deaths, and hundreds are detained.")
            elif u < CRACK_ANY[n["gov"]]:
                n["stab"] -= 0.02
                say(n, "CRACKDOWN", f"Police in {the(n['name'])} break up the protests and make arrests.")
            elif u < CRACK_ANY[n["gov"]] + CONCEDE[n["gov"]]:
                n["protests"] = 1; n["stab"] += 0.04
                n.setdefault("good", {})["concession"] = GOOD_EFFECT["concession"][0]
                say(n, "CONCESSION", f"The government of {the(n['name'])} gives in to the protesters' main demands; crowds celebrate in the streets.")
        # coup attempts
        for n in draw("coup", lambda n: {"dem": 0.08, "hyb": 1.0, "aut": 0.7, "mil": 1.3}[n["gov"]]
                      * math.exp(1.2 * n["feat"]["pov"] + 2.0 * (0.5 - n["stab"]) + 0.8 * (n["protests"] > 0)
                                 + 1.0 * n["conflict"] + 2.5 * dz(n)),
                      lambda n: True):
            n["coup_recent"] = 6; n["stab"] -= 0.15
            if rnd.random() < 0.5:
                old = n["title"]
                n.update(gov="mil", title="military council", ruling="the armed forces", next_election=None,
                         transition=e + rnd.randint(18, 48))
                say(n, "COUP", f"Coup in {the(n['name'])}: " + ("rival officers depose the military council and install their own." if old == "military council"
                    else f"officers seize power and detain the {old}. A military council takes charge and promises elections."))
            else:
                say(n, "COUP", f"Coup attempt fails in {the(n['name'])}; loyal troops put it down and the {n['title']} stays in office.")
        # civil conflict
        for n in draw("conflict", lambda n: {"dem": 0.4, "hyb": 1.2, "aut": 0.8, "mil": 1.4}[n["gov"]]
                      * math.exp(1.3 * n["feat"]["pov"] + (GRIP_ONSET if GRIP_ON else 1.5) * (0.5 - n["stab"]) + 0.6 * n["feat"]["ineq"]
                                 + 0.7 * (n["coup_recent"] > 0) + 2.0 * dz(n) + 0.4 * math.log(max(1e5, n["pop"]) / 1e7))
                      * (1 + RELAPSE * math.exp(-(e - n["peace_since"]) / 60) if n.get("peace_since") is not None else 1)
                      * (UN["pk_onset"] if n.get("un_pk", 0) > 0 else 1.0),
                      lambda n: not n["conflict"]):
            n.update(conflict=True, conflict_since=e, conflict_level=1, conflict_civil=True, conflict_with=[], conflict_groups=[]); n["stab"] -= 0.2
            say(n, "CONFLICT", f"Armed conflict breaks out in {the(n['name'])} between government forces and an insurgent coalition.")
        self.war_damage(live, e, say)
        for n in live:
            if n["conflict"] and n["conflict_since"] != e and rnd.random() < CONFLICT_END_M * grip_end(n["stab"]) * (MEDIATION if n.get("mediation", 0) > 0 else 1) * (UN["pk_end"] if n.get("un_pk", 0) > 0 else 1):
                n["conflict"] = False
                n.update(conflict_with=[], conflict_civil=False, conflict_groups=[])
                yrs = max(1, (e - n['conflict_since']) // 12)
                n["peace_since"] = e
                say(n, "PEACE", f"A ceasefire holds in {the(n['name'])} after {yrs} year{'s' if yrs != 1 else ''} of fighting.")
        # the spotlight: one per volunteer device this month, on a crisis picked at random (see SPOT)
        devices = set()
        for j in (getattr(self, "djobs", None) or {}).values():
            if j.get("by"):
                devices.add(j["by"])
        for j in (getattr(self, "jobs", None) or {}).values():
            for d in j.get("done") or []:
                if isinstance(d, (list, tuple)) and d:
                    devices.add(d[0])
        crises = [n for n in live if n.get("last") and (n["last"].get("happy", 10.0) if SHOW_RAW else self.happiness(n)) <= SPOT["watch"]]   # the number the site shows
        k = min(len(crises), SPOT["max"], max(1, len(devices)) * SPOT["per_device"])
        lit = {n["code"] for n in rnd.sample(crises, k)} if k else set()
        self.w["spotlights"] = dict(devices=len(devices), crises=len(crises), lit=sorted(lit))
        for n in live:
            pg = n.get("program")
            if pg and pg.get("months", 0) > 0:
                pg["months"] -= 1
            was_lit = n.get("spotlight")
            n["spotlight"] = n["code"] in lit
            if n["spotlight"] and not was_lit and DEVELOPMENT["on"] and DEVELOPMENT["help"] > 0 and rnd.random() < 0.3:
                say(n, "ECONOMY", rnd.choice([f"With the world's attention on {the(n['name'])}, foreign investors take a closer look; new factories are announced.",
                                              f"Investors follow the spotlight to {the(n['name'])}: new firms and jobs are on the way."]))
            n["attention"] = 1.0 if n["spotlight"] else 0.0
            if n["spotlight"] and n.get("last") and not (pg and pg.get("months", 0) > 0):
                self.spotlight_program(n, e, say)
            crisis = n in crises
            if not crisis or n.get("aid", 0) > 0 or rnd.random() >= (SPOT["aid"] if n["spotlight"] else SPOT["base"]):
                continue
            n["aid"] = AID_MONTHS
            if n["conflict"] and not n.get("mediation"):
                n["mediation"] = AID_MONTHS
                say(n, "MEDIATION", f"With the world watching, international mediators open talks in {the(n['name'])}, and donors send aid."
                    if n["spotlight"] else f"Quietly, mediators open talks in {the(n['name'])}, and some aid arrives.")
            else:
                say(n, "AID", (f"With the world watching the crisis in {the(n['name'])}, international donors pledge emergency aid."
                           if n["conflict"] or n["stab"] < 0.3 or dz(n) > 0.1 else
                           f"With the world watching, international partners fund schools, clinics and jobs programs in {the(n['name'])}.")
                    if n["spotlight"] else f"Some aid reaches {the(n['name'])}, though few abroad are paying attention.")
        for n in live:
            if n.get("aid", 0) > 0:
                n["stab"] += AID_RELIEF["stab"]
        self.un_month(e, live, say)
        # refugees: people leaving conflict zones go to neighbors
        for n in live:
            n["refugees_in"] = 0.0
            n.setdefault("mig_year", 0.0)
        for n in live:
            if n["conflict"]:
                # only the people living with the fighting flee (see CONFLICT_REACH): before Dec 8, 2026 all of a country
                # counted, so India's local conflicts sent millions a year to Bhutan (+42% a year; the real top is about 3%)
                out = n["pop"] * self.reach(n) * min(n["last"]["leave"], REFUGEE_CAP[n.get("conflict_level", 1)]) / 1000 / 12 * FLOW
                nb = [N[b] for b in n["borders"] if b in N]
                if nb and out > 0:
                    n["pop"] -= out; n["mig_year"] = n.get("mig_year", 0.0) - out
                    abroad = n.setdefault("abroad", {})                # who is sheltering this war's refugees, for when they go home
                    # shared by each neighbor's asylum law (see LAW_PER_YEAR) and size (bigger neighbors take more, as with
                    # Sudan's refugees in Egypt, Chad and South Sudan: by the square root of their population); everyone
                    # who flees finds somewhere
                    share = lambda m: m.get("law_asylum", 1.0) * math.sqrt(max(1.0, m["pop"]))
                    tw = sum(share(m) for m in nb)
                    for m in nb:
                        x = out * share(m) / tw
                        abroad[m["code"]] = abroad.get(m["code"], 0.0) + x
                        m["pop"] += x; m["refugees_in"] += x / max(1, m["pop"])
                        m["mig_year"] = m.get("mig_year", 0.0) + x
                        m["arrived"] = m.get("arrived", 0.0) + x / max(1, m["pop"])
        self.migrate(live)
        # border standoffs and wars between neighbors
        pairs = []
        for n in live:
            for b in n["borders"]:
                if b in N and n["code"] < b:
                    pairs.append((n, N[b]))
        if pairs:
            ws = [math.exp(1.5 * ((1 - a["stab"]) + (1 - b["stab"])) + 1.0 * (a["gov"] != "dem") + 1.0 * (b["gov"] != "dem")
                           + 1.5 * (dz(a) + dz(b))) * (0.05 if a["gov"] == b["gov"] == "dem" else 1) for a, b in pairs]
            tot = sum(ws)
            for (a, b), w in zip(pairs, ws):
                if rnd.random() < monthly(PER_YEAR["standoff"] * w / tot):
                    a["standoff"] = b["standoff"] = 4
                    say(a, "BORDER", f"Troops mass on the border between {the(a['name'])} and {the(b['name'])} after a disputed incident.")
                    if rnd.random() < PER_YEAR["war"] / PER_YEAR["standoff"]:
                        for x, y in ((a, b), (b, a)):
                            if not x["conflict"]:
                                x.update(conflict_civil=False, conflict_groups=[], conflict_with=[])
                            x.update(conflict=True, conflict_since=e, conflict_level=2); x["stab"] -= 0.15
                            x["conflict_with"] = sorted(set(x.get("conflict_with") or []) | {y["code"]})
                        say(a, "WAR", f"Fighting breaks out between {the(a['name'])} and {the(b['name'])}.")
        self.nuclear_month(live, e, say)
        # elections
        for n in live:
            if n["next_election"] is not None and e >= n["next_election"]:
                lose = 1 / (1 + math.exp(-(-0.4 + 4 * dz(n) + 3 * ((1 - n["last"]["civ"]) - mean_unciv) + 0.5 * (n["protests"] > 0))))
                watched = (n.get("program") or {}).get("kind") == "observers" and n["program"].get("months", 0) > 0
                if n["gov"] == "hyb":
                    lose *= 0.5 if watched else 0.25           # observers: half as tilted (see PROGRAMS)
                if watched:
                    n["program"]["months"] = 0
                if rnd.random() < lose:
                    old = n["ruling"]
                    others = [p for p in n["parties"] if p != old] or ["the opposition"]
                    n["ruling"] = rnd.choice(others) if n["gov"] == "dem" else "the ruling party"   # the winners become the new ruling party
                    n["turnover"] = 6; n["stab"] += 0.03
                    say(n, "ELECTION", f"{the(n['name'])} votes out {old}: {n['ruling']} win, and their leader becomes {n['title']}." if n["gov"] == "dem"
                        else f"Upset in {the(n['name'])}: the opposition alliance wins despite a tilted race, and its candidate becomes {n['title']}.")
                else:
                    say(n, "ELECTION", f"{the(n['name'])} re-elects {n['ruling']}" + ((" as international observers watch." if watched else " amid claims of a tilted vote.") if n["gov"] == "hyb" else "."))
                n["next_election"] = e + (rnd.choice([48, 60]) if n["gov"] == "dem" else 72)
        # regime change: transitions, backsliding, opening up
        for n in live:
            if n["gov"] == "mil" and n["transition"] is not None and e >= n["transition"]:
                if rnd.random() < 0.5:
                    n.update(gov="hyb", title=office(n["code"], n["region"], "hyb"), parties=["the ruling party", "the opposition alliance"],
                             ruling="the ruling party", next_election=e + 60, transition=None)
                    say(n, "TRANSITION", f"{the(n['name'])} returns to civilian rule: a new {n['title']} is sworn in after the first vote since the coup.")
                else:
                    n["transition"] = e + 24
                    say(n, "TRANSITION", f"{the(n['name'])}'s transitional council postpones the promised elections by two years.")
            elif n["gov"] == "dem" and n["stab"] < 0.3 and dz(n) > 0.05 and rnd.random() < 0.005:
                n["gov"] = "hyb"
                n["parties"] = ["the ruling party", "the opposition alliance"]; n["ruling"] = "the ruling party"
                say(n, "BACKSLIDING", f"The {n['title']} of {the(n['name'])} suspends parts of the constitution, citing unrest.")
            elif n["gov"] == "aut" and n["protests"] > 0 and rnd.random() < 0.01:
                n.update(gov="hyb", next_election=e + 12, parties=["the ruling party", "the opposition alliance"])
                say(n, "OPENING", f"After months of protest, {the(n['name'])} announces its first competitive elections.")
            elif n["gov"] == "hyb" and n["stab"] > 0.7 and dz(n) < 0 and rnd.random() < 0.003:
                n.update(gov="dem", parties=party_set(n["code"], n["region"], "dem", rnd)); n["ruling"] = rnd.choice(n["parties"])
                say(n, "OPENING", f"Courts and press in {the(n['name'])} win new independence; observers call it a full democracy.")
        self.good_news(rnd, live, dz, say)
        self.cyclones_month(e, rnd, live, say)
        self.laws_month(e, live, say)
        self.ubi_month(e, live, say)
        self.tech_month(e, live, say)
        self.markets_tick(e, date, rnd, live, dz, say, events)
        self.grow()
        for n in live:
            n["stab"] = max(0.02, min(0.98, n["stab"]))
            n["series"] = (n["series"] + [[e, round(n["last"]["civ"], 4), round(n["last"]["stress"], 3)]])[-240:]
            h = n["last"].get("happy")                  # happiness memory: the last two years, and the usual level (about five years)
            if h is not None:
                n["hh"] = ((n.get("hh") or []) + [round(h, 3)])[-25:]
                n["happy_usual"] = round(h if n.get("happy_usual") is None else n["happy_usual"] + (h - n["happy_usual"]) / 60, 4)
        if not W.get("warmup") and not W.get("scale_fix") and (e % 12 == 0 or "happy_fit" not in W):
            self.fit_happiness()          # worlds from before 1.6 still refit yearly; newer ones keep the scale set at day one
        if e % 12 == 0:
            self.fit_migration()
        hw = sum(self.happiness(n) * n["pop"] for n in live) / wsum
        W["world_series"] = (W["world_series"] + [[e, round(hw, 3), round(mean_stress, 3),
                                                     sum(1 for n in live if n["conflict"]), sum(1 for n in live if n["rating"])]])[-600:]
        W["events"] = (W["events"] + events)[-3000:]
        W["epoch"] = e + 1
        self.save()
        self.open_epoch()
        print(f"World: {date} done, {len(events)} headline(s). Now {self.date()}.", flush=True)

    # ------------------------------------------------------------------ growing richer
    def raw_nations(self):
        if not getattr(self, "_raw", None):
            try:
                d = json.load(open((wfile("nations.json") if os.path.exists(wfile("nations.json")) else os.path.join(self.engine_dir, "sim_data", "world", "nations.json")), encoding="utf-8"))
                self._raw = {r["iso3"]: r for r in (d["nations"] if isinstance(d, dict) else d)}
            except (OSError, ValueError, KeyError):
                self._raw = {}
        return self._raw

    def sim_year(self):
        """The calendar year the world is in, or None while it warms up."""
        if self.w["epoch"] < self.w.get("warmup", 0):
            return None
        e = self.w["epoch"] - self.w.get("warmup", 0)
        if self.w.get("start"):
            return self.w["start"][0] + (self.w["start"][1] - 1 + e) // 12
        return 2026 + e // 12

    def natural_rate(self, code, year):
        """Births minus deaths, percent a year, for a country in a year (nearest year the data has)."""
        if not hasattr(self, "_births"):
            try:
                self._births = json.load(open(wfile("births.json"), encoding="utf-8"))["rates"]
            except (OSError, ValueError, KeyError):
                self._births = {}
                print("world/births.json is missing: populations only change by migration (run update_births.bat)")
        ys = self._births.get(code)
        if not ys:
            return None
        y = min(ys, key=lambda k: abs(int(k) - year))
        return max(-2.0, min(4.0, float(ys[y])))

    def nat_curve(self, year, gdp):
        """Births minus deaths (percent a year) for a country of this income in this year: the median of real countries
        in its income band (World Bank income per person, 2023 bands), by the UN's projection for that year (2100 past it)."""
        if not hasattr(self, "_natc"):
            self._natc = {}
            raw = self.raw_nations()
            B = getattr(self, "_births", None) or (self.natural_rate("USA", 2023) is not None and self._births) or {}
            edges = (0, 1500, 3000, 6000, 12000, 25000, 50000, 1e12)
            self._natx = [math.log(x) for x in (1000, 2100, 4200, 8500, 17000, 35000, 70000)]
            self._natb = [[c for c, r in raw.items() if r.get("gdp") and edges[i] <= r["gdp"] < edges[i + 1] and c in B] for i in range(7)]
            self._natB = B
        late = max(0, int(year) - 2100)
        y = max(2023, min(2100, int(year)))
        ys = self._natc.get(y)
        if ys is None:
            ys = []
            for cs in self._natb:
                v = sorted(float(self._natB[c][str(y)]) for c in cs if str(y) in self._natB[c])
                ys.append(v[len(v) // 2] if v else (ys[-1] if ys else 2.0))
            for i in range(1, len(ys)):                  # never higher at a higher income
                ys[i] = min(ys[i], ys[i - 1])
            self._natc[y] = ys
        x, X = math.log(max(100.0, gdp)), self._natx
        def at(v):
            if x <= X[0]:
                return v[0]
            if x >= X[-1]:
                return v[-1]
            i = max(k for k in range(len(X)) if X[k] <= x)
            return v[i] + (v[i + 1] - v[i]) * (x - X[i]) / (X[i + 1] - X[i])
        if y == 2023:
            return at(ys)
        base = self.nat_curve(2023, gdp)
        v = base + NAT_DRIFT * (at(ys) - base)
        if late:          # after 2100, every income level keeps converging on the richest's (NAT_LATE years)
            r0 = self._natc[2023][-1]
            rich = r0 + NAT_DRIFT * (ys[-1] - r0)
            v = rich + (v - rich) * math.exp(-late / NAT_LATE)
        return v

    def grow(self, months=1, usual=False):
        """Each month, every country's conditions move with its own simulated economy, so years of growth reach
        people's lives: income per person grows with the country's growth less its population growth (estimated from
        its share of over-65s), and poverty falls as income rises, by the same rule the starting figures use;
        internet access keeps spreading (poverty follows the income most people feel: see below), a little more people move to cities, populations age, and unemployment
        rises when growth falls below the country's usual pace (and falls when it's above). Inequality is held where
        it is. usual=True: grow at each country's usual pace (catching up a world from before this rule)."""
        raw = self.raw_nations()
        year = self.sim_year()
        for c, n in self.w["nations"].items():
            # births and deaths: each country's population grows (or shrinks) by its real natural rate for this
            # year, the UN's projection once past today (world/births.json). Migration moves people on top of this.
            # Only while the calendar runs: warm-up months and catching up an old world aren't time passing.
            nat = None
            if year and not usual:
                if OWN_WORLD:
                    # the starting year's real rate, then the world's own: it falls as the country's income rises
                    if n.get("nat0") is None:
                        n["nat0"] = self.natural_rate(c, year)
                        n["gdp0"] = (n.get("life") or {}).get("gdp")
                    if n.get("nat0") is not None:
                        g0, g1 = n.get("gdp0"), (n.get("life") or {}).get("gdp")
                        if NAT_CURVE and g0 and g1:
                            # births minus deaths as real countries at that income have them (see NAT_CURVE), plus the
                            # country's own difference at the start, fading over NAT_CURVE years
                            y0 = (self.w.get("start") or [2026])[0]
                            if n.get("nat_off") is None:
                                n["nat_off"] = round(n["nat0"] - self.nat_curve(y0, g0), 3)
                            nat = self.nat_curve(year, g1) + n["nat_off"] * math.exp(-max(0, year - y0) / NAT_CURVE)
                            nat = max(-2.0, min(4.0, nat))
                        else:
                            drop = FLOW * BIRTH_TRANSITION * math.log(g1 / g0) if g0 and g1 else 0.0
                            nat = max(-2.0, min(4.0, n["nat0"] - max(0.0, drop)))
                else:
                    nat = self.natural_rate(c, year)
            if nat is not None:
                n["pop"] *= (1 + nat / 100) ** (months / 12)
                n["natural"] = round(nat, 3)
            r = raw.get(c)
            if not r or not r.get("gdp"):
                continue
            L = n.get("life")
            if not L:
                L = n["life"] = dict(gdp=float(r["gdp"]), urban=float(r.get("urban") or 55), unemp=float(r.get("unemp") or 6),
                                     gini=float(r.get("gini") or 36), young=float(r.get("young") or 64), net=float(r.get("net") or 50),
                                     natinc=round(max(-0.5, min(3.0, 3.2 - 0.17 * float(r.get("old") or 8))), 2))
            ec = n.get("econ") or {}
            g = ec.get("usual", 2.0) if usual else ec.get("growth", 2.0)
            # who feels it: in an unequal country more of the gains go to those already well off, so most people's
            # income (and with it poverty) moves less than the average; growth's reach shrinks about in proportion to
            # (1 - Gini). Losses in a downturn reach everyone in full.
            if nat is not None:
                L["natinc"] = round(nat, 3)        # income per person: growth less the real population growth
            share = max(0.4, min(1.3, (1 - L["gini"] / 100) / (1 - 0.36)))
            L.setdefault("felt", L["gdp"])
            for _ in range(months):
                rate = (g - L["natinc"]) / 100
                L["gdp"] *= (1 + rate) ** (1 / 12)
                L["felt"] *= (1 + (rate * share if rate > 0 else rate)) ** (1 / 12)
                L["net"] += (98.0 - L["net"]) * NET_SPREAD / 12
                L["urban"] += (90.0 - L["urban"]) * 0.008 / 12
                L["young"] += (63.0 - L["young"]) * 0.02 / 12
            # unemployment follows the economy (see OKUN): up when growth runs below the usual pace, down when above,
            # drifting back toward the country's own level
            L.setdefault("unemp0", L["unemp"])
            if not usual:
                for _ in range(months):
                    L["unemp"] += (OKUN["per_point"] * (ec.get("usual", 2.0) - ec.get("growth", 2.0)) - OKUN["back"] * (L["unemp"] - L["unemp0"])) / 12
                L["unemp"] = max(1.0, min(40.0, L["unemp"]))
            unemp = L["unemp"]
            u = (n.get("ubi") or {}).get("t", 0.0)            # a basic income: everyone gets u of the average, paid by a flat tax of u
            rf = {k: v * TRAJECTORY for k, v in self.reform_fx(n).items()}     # reforms (see REFORM_FX), at TRAJECTORY strength
            unemp = max(1.0, unemp - rf.get("unemp", 0.0) * max(0.0, unemp - 3.0))   # a job guarantee: down toward 3%
            n["feat"] = WK.features(dict(gdp=(L["felt"] * (1 - u) + u * L["gdp"]) * (1 + rf.get("income", 0.0) / 100), urban=L["urban"], unemp=unemp,
                                         gini=max(15.0, L["gini"] - rf.get("gini", 0.0)) * (1 - u), young=L["young"], net=L["net"],
                                         emp=self.work_share(n["code"], L["young"], unemp),
                                         hours=(getattr(self, "hv_hours", None) or {}).get(n["code"], 0.0) + rf.get("hours", 0.0)))
            if rf.get("dens"):
                n["feat"]["dens"] = round(max(-1.0, n["feat"]["dens"] + rf["dens"]), 4)
            n["gdp_now"] = round(L["gdp"])

    # ------------------------------------------------------------------ markets and trade
    def partners(self, n):
        """Who a country trades with most: its neighbors and the biggest economies of its region, weighted by
        the trade laws between them (deals bring them closer, tariffs and sanctions push them apart)."""
        N, T = self.w["nations"], self.w.setdefault("trade_w", {})
        if not hasattr(self, "_big"):
            self._big = {}
            for m in N.values():
                self._big.setdefault(m["region"], []).append(m)
            for r in self._big:
                self._big[r] = sorted(self._big[r], key=lambda m: -m["pop"] * (m["stats"].get("gdp") or 5000))[:4]
        out = {}
        for b in n["borders"]:
            if b in N:
                out[b] = 1.0
        for m in self._big.get(n["region"], []):
            if m["code"] != n["code"]:
                out[m["code"]] = out.get(m["code"], 0) + 0.6
        for b in list(out):
            out[b] *= T.get("|".join(sorted((n["code"], b))), 1.0)
        return out

    def markets_tick(self, e, date, rnd, live, dz, say, events):
        W, N = self.w, self.w["nations"]
        T = W.setdefault("trade_w", {})
        gd = sorted((n["stats"].get("gdp") or 3000) for n in N.values())
        for n in N.values():
            n["rich"] = round(sum(1 for x in gd if x <= (n["stats"].get("gdp") or 3000)) / len(gd), 3)
            n.setdefault("mkt", dict(i=1000.0, h=[], r=0.0))
            for k in ("tariff", "sanctions", "aid", "mediation", "austerity"):
                n[k] = max(0, n.get(k, 0) - 1)
        econ = lambda n: n["pop"] * (n["stats"].get("gdp") or 3000)

        def pick(cands, weight):
            cands = [(x, weight(x)) for x in cands]
            tot = sum(w for _, w in cands)
            if tot <= 0:
                return None
            r = rnd.random() * tot
            for x, w in cands:
                r -= w
                if r <= 0:
                    return x
            return cands[-1][0]

        def link(a, b, mult):
            key = "|".join(sorted((a["code"], b["code"])))
            T[key] = round(max(0.1, min(2.0, T.get(key, 1.0) * mult)), 3)

        # ---- trade laws
        pairs = [(n, N[b]) for n in live for b in self.partners(n) if b in N and n["code"] < b]
        for _ in range(3):
            if pairs and rnd.random() < TRADE_PER_YEAR["tariff"] / 12 / 3:
                a, b = pick(pairs, lambda p: math.sqrt(econ(p[0]) * econ(p[1])) * math.exp(2 * (dz(p[0]) + dz(p[1]))))
                if rnd.random() < 0.5:
                    a, b = b, a
                a["tariff"] = b["tariff"] = 12; link(a, b, 0.7)
                say(a, "TARIFF", f"{the(a['name'])} raises tariffs on imports from {the(b['name'])}, saying jobs at home come first. "
                                 f"{cap(the(b['name']))} promises to respond.")
            if pairs and rnd.random() < TRADE_PER_YEAR["deal"] / 12 / 3:
                a, b = pick(pairs, lambda p: math.sqrt(econ(p[0]) * econ(p[1])) * (p[0]["stab"] + p[1]["stab"])
                            * (2 if p[0]["gov"] == p[1]["gov"] == "dem" else 1))
                link(a, b, 1.3)
                say(a, "DEAL", f"{the(a['name'])} and {the(b['name'])} sign a trade agreement cutting tariffs on most goods.")
        for _ in range(this_month(rnd, TRADE_PER_YEAR["sanctions"])):
            tgt = pick([n for n in live if not n.get("sanctions")],
                       lambda n: (3 if n["coup_recent"] else 0) + (2 if n["conflict"] else 0) + (1.5 if n["gov"] in ("aut", "mil") else 0.05)
                       + (2 if n["crackdown"] else 0))
            big = [m for m in sorted(live, key=lambda m: -econ(m))[:12] if m["gov"] == "dem" and tgt and m["code"] != tgt["code"]]
            if tgt and big:
                by = rnd.choice(big)
                tgt["sanctions"] = rnd.randint(12, 36)
                for m in big[:5]:
                    link(m, tgt, 0.3)
                why = ("after the coup" if tgt["coup_recent"] else "over the fighting" if tgt["conflict"]
                       else "over the crackdown on protesters" if tgt["crackdown"] else "over its treatment of the opposition")
                say(tgt, "SANCTIONS", f"{the(by['name'])} and its allies impose sanctions on {the(tgt['name'])} {why}, freezing state assets "
                                      f"and cutting off most trade.")
        for n in live:
            if n.get("sanctions") == 1:
                say(n, "TRADE", f"Sanctions on {the(n['name'])} are lifted; trade starts to recover.")
        for _ in range(this_month(rnd, TRADE_PER_YEAR["export_ban"])):
            n = pick(live, lambda n: math.exp(3 * dz(n) + 1.2 * n["feat"]["pov"]) * math.sqrt(n["pop"]))
            if n:
                say(n, "BAN", f"{the(n['name'])} bans exports of {rnd.choice(GOODS)} to keep prices down at home; buyers abroad scramble.")
                for b in self.partners(n):
                    if b in N:
                        N[b]["mkt"]["_ban"] = True

        # ---- prices and growth
        self.regime_fix(live, rnd)
        self.future_month(e, live, say, rnd)
        enso_food = self.enso_step(e, say)
        spike = 0.0
        if rnd.random() < monthly(ECON["energy_spike"]):
            spike = rnd.uniform(2.0, 5.0)
            say(None, "ECONOMY", rnd.choice(["Energy prices spike worldwide after supply cuts; fuel and heating bills jump.",
                                               "Oil and gas prices surge as shipping routes are disrupted; prices rise everywhere."]))
        elif rnd.random() < monthly(ECON["food_spike"]):
            spike = rnd.uniform(0.8, 2.0)
            say(None, "ECONOMY", "Poor harvests send world food prices to their highest in years.")
        elif rnd.random() < monthly(ECON["food_glut"]):
            spike = -rnd.uniform(0.5, 1.2)
            say(None, "ECONOMY", "Bumper harvests around the world bring food prices down; families' grocery bills ease.")
        spike += enso_food
        hit_infl, news = {}, []
        dev_t = self.develop(live)
        dev_m = 1 - (1 - DEVELOPMENT["pull"]) ** (1 / 12)
        for ev in events:
            if ev[2] and ev[4] in ("CONFLICT", "WAR", "COUP"):
                hit_infl[ev[2]] = hit_infl.get(ev[2], 0) + rnd.uniform(2, 6)
            if ev[2] and ev[4] == "SANCTIONS":
                hit_infl[ev[2]] = hit_infl.get(ev[2], 0) + rnd.uniform(5, 15)     # the currency collapses
            if ev[2] and ev[4] in ("TARIFF", "BAN"):
                hit_infl[ev[2]] = hit_infl.get(ev[2], 0) + rnd.uniform(0.2, 0.8)
        for n in live:
            ec = n.setdefault("econ", dict(infl=4.0, growth=3.0, anchor=4.0, usual=3.0, rate=4.5, stag=False, real=False))
            poor = 1 - n.get("rich", 0.5)
            dt = dev_t.get(n["code"])
            if dt:                                                       # development and investment (see DEVELOPMENT)
                ec["usual"] = round(max(-1.0, min(8.0, ec["usual"] + dev_m * (dt[0] - ec["usual"]))), 3)
                ec["fdi"] = round(dt[1], 2)
            # prices drift back toward their usual level; shocks hit importers and poorer countries harder
            shock = spike * (0.6 + 0.8 * poor) * (0.7 + 0.6 * min(1.5, n.get("open", 50) / 100)) + hit_infl.get(n["code"], 0.0)
            en = n.get("enso")
            if en:                                                       # El Nino / La Nina here (see ENSO_FX)
                shock += self.enso_farm(n) * (ENSO_FX["infl"] * en.get("dry", 0) - ENSO_FX["rain_infl"] * en.get("rain", 0))
            pull = 0.06 if n["gov"] == "dem" else 0.035                 # independent central banks pull it back faster
            # two parts: the underlying rate (slow to move, slow to come back) and price shocks that fade within a year or so
            base = ec.get("base", ec["infl"]); tmp = ec.get("tmp", 0.0)
            # war keeps prices up only as far as it reaches: a minor conflict in a big country barely moves them
            persistent = (0.6 if n.get("sanctions") else 0) + (0.3 * CONFLICT_WEIGHT[n.get("conflict_level", 1)] * self.reach(n) if n["conflict"] else 0)
            # the extra swing (INFL_SWING) goes into the short-lived part, so prices jump around a year but don't wander off for good
            base = base + pull * (ec["anchor"] + 20 * persistent - base) + rnd.gauss(0, 0.15 + 0.25 * poor)
            tmp = tmp * 0.85 + shock - persistent + rnd.gauss(0, (INFL_SWING - 1) * (0.15 + 0.25 * poor))
            infl = base + tmp
            # the central bank answers inflation with rates; high rates slow the economy a few months later
            rate = ec["anchor"] + 0.5 + 1.5 * (infl - ec["anchor"]) if n["gov"] == "dem" else ec["anchor"] + 0.5 + 0.8 * (infl - ec["anchor"])
            rate = max(0.0, min(60.0, rate))
            noise = rnd.gauss(0, 0.3)        # only this random part gets SWING; wars, sanctions and rates keep TRAJECTORY
            dev = - 0.04 * max(0.0, rate - ec["anchor"] - 1.5)
            dev -= 0.4 * self.war_share(n)
            if en:
                dev -= self.enso_farm(n) * (ENSO_FX["growth"] * en.get("dry", 0) + ENSO_FX["flood_growth"] * en.get("flood", 0)
                                            - ENSO_FX["rain_growth"] * en.get("rain", 0))
            if n.get("damage", 0) > 0.005 and not n["conflict"]:         # rebuilding: the work itself lifts the economy
                dev += 0.15 * n.get("rebuild_rate", 0.0) / REBUILD_M * min(1.0, n["damage"] * 4)
            dev -= 0.3 if n.get("sanctions") else 0
            dev -= 0.15 * spike * (0.5 + poor)
            dev -= 0.2 if n["coup_recent"] else 0
            dev -= UBI["growth"] * (n.get("ubi") or {}).get("t", 0.0) / 0.15     # the tax that pays for a basic income
            dev -= self.ocean_drag(n)                                    # cyclones and El Nino's fisheries (see CYCLONE)
            dev += self.build_boost(n)                                   # projects being built (see PROJECT_COST)
            g = ec["growth"] + 0.08 * (ec["usual"] - ec["growth"]) + TRAJECTORY * dev + SWING * noise   # real-pace swings (see SWING)
            infl, g = max(-3.0, min(400.0, infl)), max(-20.0, min(15.0, g))
            was = ec.get("stag", False)
            stag = infl >= max(ECON["stag_infl"], ec["anchor"] + 3) and g <= ECON["stag_growth"]
            big = econ(n)
            if stag and not was:
                news.append((big, n, f"Stagflation in {the(n['name'])}: prices are up {infl:.0f}% on a year ago while the economy stalls."))
            elif infl >= 20 and ec["infl"] < 20:
                news.append((big, n, f"Inflation in {the(n['name'])} passes {int(infl // 5 * 5)}%; the central bank raises rates to {rate:.0f}%."))
            elif g < -1.5 and ec["growth"] >= -1.5:
                news.append((big, n, f"{cap(the(n['name']))} falls into recession."))
            ec.update(infl=round(infl, 2), growth=round(g, 2), rate=round(rate, 2), stag=stag, base=round(base, 3), tmp=round(tmp, 3))
            if OWN_WORLD and GROWTH_MEMORY:      # the usual pace is the world's own from here on (see GROWTH_MEMORY)
                ec["usual"] = round(max(-1.0, min(8.0, ec["usual"] + GROWTH_MEMORY * (g - ec["usual"]))), 3)
            if ANCHOR_MEMORY:                    # the settling level is the world's own from here on (see ANCHOR_MEMORY)
                # it follows the underlying rate, not passing price spikes: a one-off energy or food shock fades without
                # raising where prices settle for good (only lasting inflation does)
                ec["anchor"] = round(max(0.5, min(30.0, ec["anchor"] + ANCHOR_MEMORY * (base - ec["anchor"]))), 3)
            f = n.get("fiscal")
            if f:
                # the budget: back toward the country's usual balance, minus reforms it borrowed for, worse in recessions
                # and wars, and worse when interest rates climb (a quarter of the debt reprices at the new rate)
                f["sb"] += FISCAL["back"] * (f["usual"] - f["sb"])
                f["unf"] *= 1 - FISCAL["unfunded_fade"]          # over the years, borrowed-for programs get taxed for or trimmed
                bal = (f["sb"] - f["unf"] + FISCAL["cyc"] * (g - ec["usual"]) - FISCAL["war"] * self.war_share(n)
                       - 0.25 * f["debt"] / 100 * max(0.0, rate - f["rate0"]))
                # debt: this month's deficit adds to it; growth and inflation shrink it as a share of the economy
                f["debt"] = max(0.0, min(400.0, f["debt"] / (1 + max(-20.0, g + infl) / 1200) - bal / 12))
                f.update(bal=round(bal, 2), debt=round(f["debt"], 2), sb=round(f["sb"], 3), unf=round(f["unf"], 3))
        for _, n, text in sorted(news, key=lambda x: -x[0])[:2]:     # the two biggest economies' news, not every country's
            say(n, "ECONOMY", text)
        # debt crises: rare, and only far above the country's debt limit (rough: about 1-2 a year worldwide)
        over = [(n, math.exp((n["fiscal"]["debt"] - debt_limit(n)) / 20) * (1.5 if n["fiscal"]["bal"] < -5 else 1.0))
                for n in live if n.get("fiscal") and n["fiscal"]["debt"] > debt_limit(n) * 1.1 and not n.get("austerity")]
        tot = sum(w for _, w in over) + 20.0                       # the 20: most indebted years pass without a crisis
        for n, w in over:
            if rnd.random() < monthly(FISCAL["crisis"] * w / tot):
                f, ec = n["fiscal"], n["econ"]
                f["debt"] = round(f["debt"] * (1 - FISCAL["haircut"]), 1); f["sb"] += FISCAL["cuts"]; f["unf"] *= 0.5
                n["austerity"] = FISCAL["austerity"]; n["stab"] -= 0.05
                ec["growth"] = round(ec["growth"] - 2.0, 2); ec["tmp"] = round(ec.get("tmp", 0.0) + 3.0 * (1 - n.get("rich", 0.5)), 3)
                say(n, "DEBT", f"{cap(the(n['name']))} can't keep up the payments on its debt: it agrees a bailout and deep spending cuts, "
                               f"and lenders write off part of what it owes.")

        # ---- the world market this month
        f = rnd.gauss(MKT["drift"], MKT["world_sd"])
        if rnd.random() < monthly(MKT["crash"]):
            f -= rnd.uniform(0.15, 0.28)
            say(None, "MARKETS", rnd.choice(["Global markets crash as a wave of selling spreads from one exchange to the next.",
                                               "A banking scare sends world markets into their worst month in years.",
                                               "Stock markets plunge worldwide as lenders pull back and companies cut jobs."]))
        elif rnd.random() < monthly(MKT["correction"]):
            f -= rnd.uniform(0.06, 0.11)
            say(None, "MARKETS", "World markets slide about a tenth from their highs on worries about growth.")
        elif rnd.random() < monthly(MKT["rally"]):
            f += rnd.uniform(0.05, 0.09)
            say(None, "MARKETS", "World markets rally on strong earnings and easing prices.")
        hit = {}
        for ev in events:                                # what happened in each country this month moves its market
            if ev[2]:
                hit[ev[2]] = hit.get(ev[2], 0.0) + TRAJECTORY * SHOCK.get(ev[4], 0.0) + (rnd.uniform(-0.02, 0.02) if ev[4] == "ELECTION" else 0)
        own, big_moves = {}, []
        for n in live:
            m = n["mkt"]
            prev = m.get("happy")
            m["happy"] = n["last"]["happy"]
            fund = (0.05 * (n["last"]["happy"] - prev) if prev is not None else 0.0) - 0.02 * dz(n) - 0.012 * self.war_share(n)
            fund += -0.04 if n.get("sanctions") else 0
            fund += -0.01 if m.pop("_ban", False) else 0
            ec = n["econ"]
            fund += 0.6 * ec["infl"] / 1200 - 0.004 * max(0.0, ec["rate"] - ec["anchor"] - 1) / 1 * 0.25 + 0.0015 * (ec["growth"] - ec["usual"])
            fund -= 0.01 if ec["stag"] else 0
            sd = 0.025 + 0.05 * (1 - n["rich"])
            # growth makes up for bad months over time (and for the drag of a bumpy ride)
            own[n["code"]] = 0.003 + 0.5 * sd * sd + fund + 0.6 * hit.get(n["code"], 0.0) + rnd.gauss(0, sd)
        for n in live:
            m = n["mkt"]
            beta = 0.6 + 0.6 * n["rich"]
            ps = self.partners(n)
            spill = sum(own.get(b, 0) * w for b, w in ps.items()) / max(1e-9, sum(ps.values())) if ps else 0.0
            r = beta * f + own[n["code"]] + 0.25 * min(1.5, n["open"] / 100) * spill
            r = max(-0.6, min(0.6, r))
            m["r"] = round(r, 4)
            m["i"] = round(max(1.0, m["i"] * (1 + r)), 2)
            m["h"] = (m["h"] + [m["i"]])[-240:]
            if abs(r) >= 0.2 and n["pop"] > 4e6:
                big_moves.append((abs(r), n, r))
        for _, n, r in sorted(big_moves, key=lambda x: -x[0])[:2]:
            say(n, "MARKETS", f"{the(n['name'])}'s stock market {'jumps' if r > 0 else 'falls'} {abs(r):.0%} this month.")
        tot = sum(econ(n) for n in live) or 1
        wr = sum(econ(n) * n["mkt"]["r"] for n in live) / tot
        wm = W.setdefault("market", dict(i=1000.0, h=[]))
        wm["r"] = round(wr, 4)
        wm["i"] = round(wm["i"] * (1 + wr), 2)
        wm["h"] = (wm["h"] + [[e, wm["i"]]])[-600:]
        wi = sum(econ(n) * n["econ"]["infl"] for n in live) / tot
        wg = sum(econ(n) * n["econ"]["growth"] for n in live) / tot
        stag_w = wi >= 5 and wg <= 1.5
        if stag_w and not wm.get("stag"):
            say(None, "ECONOMY", f"Economists warn of global stagflation: world prices are rising {wi:.1f}% a year while growth slows to {wg:.1f}%.")
        wm.update(infl=round(wi, 2), growth=round(wg, 2), stag=stag_w)

    def markets(self):
        """The exchange view: every country's index, the world index, and the trade and market news."""
        with self.lock:
            W, N = self.w, self.w["nations"]
            def chg(h, k):
                return round(h[-1] / h[-1 - k] - 1, 4) if len(h) > k and h[-1 - k] else None
            rows = {}
            for n in N.values():
                m = n.get("mkt")
                if not m or not m["h"]:
                    continue
                h = m["h"]
                ec = n.get("econ") or {}
                flags = [x for x, on in (("stagflation", ec.get("stag")), ("recession", ec.get("growth", 1) < 0),
                                          ("sanctions", n.get("sanctions", 0) > 0), ("tariffs", n.get("tariff", 0) > 0),
                                          ("conflict", n["conflict"]), ("protests", n["protests"] > 0)) if on]
                rows[n["num"]] = dict(t=n["code"], name=n["name"], region=n["region"], i=m["i"], m1=chg(h, 1), m12=chg(h, 12),
                                      h=h[-48:], open=n.get("open"), real_open=n.get("open_real", False), flags=flags,
                                      happy=round(self.happiness(n), 2) if n["last"] else None, gov=GOV_LABEL[n["gov"]],
                                      infl=ec.get("infl"), growth=ec.get("growth"),
                                      partners=[N[b]["name"] for b, _ in sorted(self.partners(n).items(), key=lambda x: -x[1])[:5] if b in N])
            wm = W.get("market") or dict(i=1000.0, h=[])
            wh = [x[1] for x in wm["h"]]
            kinds = ("TARIFF", "DEAL", "SANCTIONS", "BAN", "TRADE", "MARKETS", "ECONOMY")
            ev = [[x[1], x[3], x[4], x[5]] for x in W["events"][-400:] if x[4] in kinds][::-1][:60]
            return dict(date=self.date(), warming=[W["epoch"], W["warmup"]] if W["epoch"] < W.get("warmup", 0) else None, epoch=W["epoch"], start=W.get("start"), version=W.get("version"), month_secs=self.month_secs,
                        world=dict(i=wm["i"], m1=chg(wh, 1), m12=chg(wh, 12), h=wm["h"][-240:], infl=wm.get("infl"), growth=wm.get("growth"),
                                   stag=wm.get("stag", False)),
                        nations=rows, events=ev,
                        note="A simulated market: it moves with the simulated world's own events, not real prices.")

    @staticmethod
    def _lg(h):
        h = min(9.99, max(0.01, h))
        return math.log(h / (10 - h))

    def anchored(self, n, raw):
        """Happiness as shown: the simulation's own number with the country's anchor (see STABILITY_ANCHOR). On the
        curve, the anchor is a step along it (anchor_k). A world anchored before Dec 10 takes its step the first month
        this runs, from where the country stands that month, so nobody's happiness jumps; only later moves change."""
        if ANCHOR_ON_CURVE and "anchor" in n:
            if n.get("anchor_k") is None:
                old = max(0.0, min(10.0, raw + n["anchor"]))
                n["anchor_k"] = round(self._lg(old) - self._lg(raw), 6)
            on = 10 / (1 + math.exp(-(self._lg(raw) + n["anchor_k"])))
            if ANCHOR_MIX < 1:
                if n.get("anchor_mix") != ANCHOR_MIX:
                    # the blend changed (or is new): the added part is set once so this month's happiness stays where it
                    # was, and only later moves follow the new blend (no jump on the globe)
                    was_mix = n.get("anchor_mix", 1.0)
                    old = was_mix * on + (1 - was_mix) * max(0.0, min(10.0, raw + n.get("anchor_add", n["anchor"])))
                    n["anchor_add"] = round((old - ANCHOR_MIX * on) / (1 - ANCHOR_MIX) - raw, 6)
                    n["anchor_mix"] = ANCHOR_MIX
                on = ANCHOR_MIX * on + (1 - ANCHOR_MIX) * max(0.0, min(10.0, raw + n.get("anchor_add", n["anchor"])))
            return round(on, 5)
        return round(max(0.0, min(10.0, raw + n.get("anchor", 0.0))), 5)

    def anchor_now(self, N):
        """This month's happiness with each country's stability anchor added (see STABILITY_ANCHOR); the simulation's
        own number is kept as happy_raw."""
        for n in N.values():
            v = n.get("last")
            if v and "happy" in v:
                v["happy_raw"] = v["happy"]
                v["happy"] = self.anchored(n, v["happy"])

    def set_anchors(self, N):
        """Once, at the end of the warm-up: each country's anchor is its survey happiness less what the simulation
        computes (countries with no survey get none)."""
        if not STABILITY_ANCHOR or self.w.get("anchored"):
            return
        for n in N.values():
            v, s = n.get("last"), n["stats"].get("happiness")
            if v and "happy_raw" in v and s is not None:
                n["anchor"] = round(s - v["happy_raw"], 4)
                n["anchor_k"] = round(self._lg(s) - self._lg(v["happy_raw"]), 6)
                v["happy"] = self.anchored(n, v["happy_raw"])
        self.w["anchored"] = self.w["epoch"]
        got = [n["anchor"] for n in N.values() if "anchor" in n]
        if got:
            print(f"Stability anchor set for {len(got)} countries (average gap {sum(abs(x) for x in got) / len(got):.2f} points)", flush=True)

    def apply_detail(self, N):
        """Each nation takes its finest level whose regions all finished this month (and have warmed up)."""
        if not self.djobs:
            return
        D = self.w["detail"]
        by = {}                                         # (level, nation) -> [(region result, agents)], and how many regions it has
        need = {}
        for (k, p), j in self.djobs.items():
            rec = D.get(f"{k}.{p}") or {}
            ok = j["result"] is not None and rec.get("age", 0) >= WARM_MONTHS
            for code, a in self.piece_nations(k, p):
                c = code.split("#")[0]
                need[(k, c)] = need.get((k, c), 0) + 1
                if ok:
                    by.setdefault((k, c), []).append((j["result"][code], a, code))
        counts = [0] * len(LAYERS)
        for c, n in N.items():
            if not n.get("last"):
                continue
            for k in range(len(LAYERS) - 1, 0, -1):
                got = by.get((k, c), [])
                if not got or len(got) != need.get((k, c)):
                    continue
                tot = sum(a for _, a, _ in got)
                v = {f: sum(r[f] * a for r, a, _ in got) / tot for f in ("happy", "civ", "stress", "irr", "conn", "leave")}
                low = n["last"]
                if any(abs(v[f] - low[f]) > GUARD[f] for f in GUARD):
                    continue                            # far from the Low run: don't trust it this month
                n["last"] = {f: round(x, 5) for f, x in v.items()}
                n["detail"] = k
                n["detail_agents"] = tot
                gregs = (self.w.get("gdl_regions") or {}).get(str(k), {})
                tr = (self.w.get("town_regions") or {}).get(str(k), {})
                if c != COUNTY_NATION and any(code in gregs for _, _, code in got):
                    self.w.setdefault("region_results", {})[c] = dict(level=k, epoch=self.w["epoch"], regions={
                        code: dict(gdl=gregs.get(code, []), happy=round(self.anchored(N[c], r["happy"]), 4), stress=round(r["stress"], 4), conn=round(r["conn"], 4),
                                   **({"towns": tr[code]["towns"]} if code in tr else {}))
                        for r, a, code in got})
                if c == COUNTY_NATION and (self.w.get("county_regions") or {}).get(str(k)):
                    regs = self.w["county_regions"][str(k)]
                    self.w["county_results"] = dict(level=k, epoch=self.w["epoch"], regions={
                        code: dict(fips=regs.get(code, []), happy=round(self.anchored(N[c], r["happy"]), 4), stress=round(r["stress"], 4), conn=round(r["conn"], 4))
                        for r, a, code in got})
                    self.fit_counties()
                break
            counts[n.get("detail", 0)] += 1
        self.w["detail_counts"] = counts
        self.reload_oecd()
        if self.oecd_regions and (self.w.get("region_results") or self.w.get("county_results")):
            self.fit_regions()
        self.w["detail_pieces"] = [[sum(1 for (k, _), j in self.djobs.items() if k == kk and j["result"] is not None),
                                    len(self.w["layers"][kk - 1]["pieces"])] for kk in range(1, len(LAYERS))]

    # ------------------------------------------------------------------ happiness
    def unruled(self, h):
        """A world average on the survey ruler, back on the simulation's own scale (what the site shows)."""
        if h is None or not SHOW_RAW:
            return h
        f = self.scale_now()
        return round((h - f["a"]) / f["b"], 3) if f.get("b") else h

    def scale_now(self):
        """The happiness scale in use. Until the warm-up ends and the scale is set for good, a provisional one made
        the same way (the simulation's spread matched to the surveys'), worked out each month and not kept. Before,
        the warm-up months showed the simulation's raw numbers, with no scale at all, so right after a fresh start
        rich countries read 8 and 9 for a few minutes and then dropped to their survey level (the US from 8 to 6.8)."""
        f = self.w.get("happy_fit")
        if f:
            return f
        prov = getattr(self, "_prov_fit", None)
        if prov and prov[0] == self.w["epoch"]:
            return prov[1]
        pts = [(n["last"]["happy"], n["stats"].get("happiness"), math.sqrt(n["pop"])) for n in self.w["nations"].values()
               if n.get("last") and "happy" in n["last"] and n["stats"].get("happiness") is not None]
        f = dict(a=0.0, b=1.0)
        if len(pts) >= 10:
            sw = sum(w for _, _, w in pts)
            mx = sum(x * w for x, _, w in pts) / sw; my = sum(y * w for _, y, w in pts) / sw
            sxx = sum(w * (x - mx) ** 2 for x, _, w in pts); syy = sum(w * (y - my) ** 2 for _, y, w in pts)
            sxy = sum(w * (x - mx) * (y - my) for x, y, w in pts)
            b = math.sqrt(syy / sxx) if sxx > 0 and sxy > 0 else 1.0
            f = dict(a=my - b * mx, b=b)
        self._prov_fit = (self.w["epoch"], f)
        return f

    def fit_happiness(self):
        """Line the simulation's happiness up with real life-satisfaction surveys (weighted least squares
        over every country with a survey), and keep how well they agree (r) to publish."""
        pts = [(n["last"]["happy"], n["stats"].get("happiness"), math.sqrt(n["pop"])) for n in self.w["nations"].values()
               if n["last"] and "happy" in n["last"] and n["stats"].get("happiness") is not None]
        if len(pts) < 10:
            self.w["happy_fit"] = dict(a=0.0, b=1.0, r=None, n=len(pts))
            return
        sw = sum(w for _, _, w in pts)
        mx = sum(x * w for x, _, w in pts) / sw; my = sum(y * w for _, y, w in pts) / sw
        sxx = sum(w * (x - mx) ** 2 for x, _, w in pts); sxy = sum(w * (x - mx) * (y - my) for x, y, w in pts)
        syy = sum(w * (y - my) ** 2 for _, y, w in pts)
        if self.w.get("warmup") or self.w.get("scale_fix"):
            # set once, at the end of the warm-up: the simulation's spread matched to the surveys' spread (not a
            # least-squares line, which squeezes every country toward the middle), and kept from then on
            b = math.sqrt(syy / sxx) if sxx > 0 and sxy > 0 else 1.0
            self.w["happy_fit"] = dict(a=round(my - b * mx, 4), b=round(b, 4), n=len(pts), frozen=self.w["epoch"],
                                       r=round(sxy / math.sqrt(sxx * syy), 3) if sxx > 0 and syy > 0 else None)
            return
        b = max(0.3, min(3.0, sxy / sxx)) if sxx > 0 else 1.0
        self.w["happy_fit"] = dict(a=round(my - b * mx, 4), b=round(b, 4), n=len(pts),
                                   r=round(sxy / math.sqrt(sxx * syy), 3) if sxx > 0 and syy > 0 else None)

    def fit_counties(self):
        """How the simulated counties line up with the CDC's county survey figures: groups ranked by simulated stress
        against their share of adults in frequent mental distress, and by simulated connection against loneliness."""
        R = (self.w.get("county_results") or {}).get("regions") or {}
        C = self.counties
        def group(fs, k):
            xs = [(C[f][k], C[f]["pop"]) for f in fs if f in C and k in C[f]]
            return sum(v * p for v, p in xs) / sum(p for _, p in xs) if xs else None
        def rho(a, b):
            if len(a) < 20:
                return None
            ra = {i: r for r, i in enumerate(sorted(range(len(a)), key=lambda j: a[j]))}
            rb = {i: r for r, i in enumerate(sorted(range(len(b)), key=lambda j: b[j]))}
            n = len(a)
            return round(1 - 6 * sum((ra[i] - rb[i]) ** 2 for i in range(n)) / (n * (n * n - 1)), 3)
        out = {}
        for key, sim, real, sign in (("distress", "stress", "t_mhlth", 1), ("lonely", "conn", "t_loneliness", -1)):
            pts = [(sign * r[sim], group(r["fips"], real)) for r in R.values()]
            pts = [p for p in pts if p[1] is not None]
            out[key] = dict(rank=rho([p[0] for p in pts], [p[1] for p in pts]), n=len(pts))
        self.w["county_fit"] = out

    @staticmethod
    def _norm(s):
        import unicodedata
        s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
        s = re.sub(r"\(.*?\)", " ", s)
        s = re.sub(r"\b(region|province|state|prefecture|county|district|voivodeship|autonomous|community|of|the|and|de|del|la)\b", " ", s)
        return set(w for w in re.split(r"[^a-z]+", s) if len(w) > 2)

    def fit_regions(self):
        """The simulation's regions against the OECD's regional life satisfaction (Gallup World Poll), which the model
        never uses: within each country, does it rank its regions the way people there rate their lives? US states
        come from the county results. Scored as the average rank match within countries with 4+ matched regions."""
        G = {r["code"]: r for rs in self.regions.values() for r in rs}
        by = {}                                   # country -> [(simulated happiness, real life satisfaction, name)]
        for c, res in (self.w.get("region_results") or {}).items():
            oecd = [o for o in self.oecd_regions if o["iso3"] == c and o.get("life_sat") is not None]
            if not oecd:
                continue
            for code, r in res["regions"].items():
                names = [G[g]["region"] for g in r["gdl"] if g in G]
                if len(names) != 1:
                    continue                      # a grouped region can't be matched to one OECD region
                a = self._norm(names[0])
                best = max(oecd, key=lambda o: len(a & self._norm(o["region"])) / max(1, len(a | self._norm(o["region"]))))
                if a and len(a & self._norm(best["region"])) / max(1, len(a | self._norm(best["region"]))) >= 0.5:
                    by.setdefault(c, []).append((r["happy"], best["life_sat"], names[0]))
        US = {"AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California", "CO": "Colorado", "CT": "Connecticut",
              "DE": "Delaware", "DC": "District of Columbia", "FL": "Florida", "GA": "Georgia", "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois",
              "IN": "Indiana", "IA": "Iowa", "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine", "MD": "Maryland",
              "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi", "MO": "Missouri", "MT": "Montana",
              "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico", "NY": "New York",
              "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma", "OR": "Oregon", "PA": "Pennsylvania",
              "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota", "TN": "Tennessee", "TX": "Texas", "UT": "Utah",
              "VT": "Vermont", "VA": "Virginia", "WA": "Washington", "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming"}
        CR = (self.w.get("county_results") or {}).get("regions") or {}
        if CR and self.counties:
            st = {}
            for r in CR.values():
                for f in r["fips"]:
                    if f in self.counties:
                        s = st.setdefault(self.counties[f]["st"], [0.0, 0.0]); p = self.counties[f]["pop"]
                        s[0] += r["happy"] * p; s[1] += p
            o = {x["region"]: x["life_sat"] for x in self.oecd_regions if x["iso3"] == COUNTY_NATION and x.get("life_sat") is not None}
            for ab, (hs, ps) in st.items():
                if US.get(ab) in o and ps:
                    by.setdefault(COUNTY_NATION, []).append((hs / ps, o[US[ab]], US[ab]))
        def rho(pts):
            n = len(pts)
            ra = {i: r for r, i in enumerate(sorted(range(n), key=lambda j: pts[j][0]))}
            rb = {i: r for r, i in enumerate(sorted(range(n), key=lambda j: pts[j][1]))}
            return 1 - 6 * sum((ra[i] - rb[i]) ** 2 for i in range(n)) / (n * (n * n - 1))
        per = {c: dict(rank=round(rho(p), 3), n=len(p)) for c, p in by.items() if len(p) >= 4}
        tot = sum(v["n"] for v in per.values())
        self.w["region_fit"] = dict(countries=per, regions=tot,
                                    within=round(sum(v["rank"] * v["n"] for v in per.values()) / tot, 3) if tot else None)

    def region_public(self):
        """Every country's simulated regions (happiness on the survey scale) and how they compare with the OECD's."""
        with self.lock:
            f = self.scale_now()
            G = {r["code"]: r for rs in (self.regions or {}).values() for r in rs}
            out = {}
            for c, res in (self.w.get("region_results") or {}).items():
                out[c] = [dict(regions=[G[g]["region"] for g in r["gdl"] if g in G], happiness=round(r["happy"], 2) if SHOW_RAW else round(max(0.0, min(10.0, f["a"] + f["b"] * r["happy"])), 2))
                          for r in res["regions"].values()]
            return dict(date=self.date(), countries=out, fit=self.w.get("region_fit"),
                        source="Simulated; regional conditions from the Global Data Lab (https://globaldatalab.org/shdi/), checked against the OECD Regional Well-Being database")

    def county_public(self):
        """Each US county's simulated happiness on the survey scale (0-10), from the finest level that ran this month."""
        with self.lock:
            R = (self.w.get("county_results") or {}).get("regions") or {}
            f = self.scale_now()
            out = {}
            for r in R.values():
                h = round(r["happy"], 2) if SHOW_RAW else round(max(0.0, min(10.0, f["a"] + f["b"] * r["happy"])), 2)
                for fips in r["fips"]:
                    out[fips] = h
            C = self.counties
            pts = [[f, C[f]["lat"], C[f]["lon"], h] for f, h in out.items() if f in C and "lat" in C[f]]   # for the globe: nearest county centre
            return dict(date=self.date(), level=LAYERS[(self.w.get("county_results") or {}).get("level", 0)]["name"] if R else None,
                        counties=out, pts=pts, fit=self.w.get("county_fit"),
                        source="Simulated; county conditions from the U.S. Census Bureau ACS via CDC PLACES")

    def happiness(self, n):
        f = self.scale_now()
        return max(0.0, min(10.0, f["a"] + f["b"] * n["last"].get("happy", 5.0)))

    # ------------------------------------------------------------------ public view
    def public(self):
        with self.lock:
            W, N = self.w, self.w["nations"]
            nations = {}
            for n in N.values():
                if not n["last"]:
                    continue
                nations[n["num"]] = dict(name=n["name"], happiness=round(n["last"].get("happy", 0.0), 2) if SHOW_RAW else round(self.happiness(n), 2), survey=n["stats"].get("happiness"),
                                         survey_year=n["stats"].get("happiness_year"), gov=GOV_LABEL[n["gov"]],
                                         office=n["title"], ruling=n["ruling"], conflict=n["conflict"], protests=n["protests"] > 0,
                                         war_with=[N[c]["name"] for c in (n.get("conflict_with") or []) if c in N] if n["conflict"] else [],
                                         civil=bool(n.get("conflict_civil")) if n["conflict"] else False,
                                         conflict_level=n.get("conflict_level", 1) if n["conflict"] else 0,
                                         groups=(n.get("conflict_groups") or []) if n["conflict"] else [],
                                         pop=round(n["pop"]), detail=LAYERS[n.get("detail", 0)]["name"],
                                         attention=n.get("attention", 0), spotlight=bool(n.get("spotlight")), aid=n.get("aid", 0) > 0, mediation=n.get("mediation", 0) > 0,
                                         debt=round((n.get("fiscal") or {}).get("debt", 0)), deficit=round(-(n.get("fiscal") or {}).get("bal", 0), 1),
                                         debt_real=(n.get("fiscal") or {}).get("real", False), austerity=n.get("austerity", 0) > 0,
                                         netmig=n.get("mig_last"),
                                         glow=round(self.glow(n), 3), era=n.get("era", 0), tech=ERAS[n["era"] - 1][1] if n.get("era") else None,
                                         dry=round((n.get("enso") or {}).get("dry", 0.0), 3), wet=round(((n.get("enso") or {}).get("rain", 0.0) + (n.get("enso") or {}).get("flood", 0.0)), 3),
                                         regrow=round(max(0.0, (W["epoch"] - n["era_since"][4]) / 12), 1) if len(n.get("era_since") or []) >= 5 else 0.0,
                                         netmig_real=round(n["netmig_real"] / n["pop"] * 1000, 2) if n.get("netmig_real") is not None and n["pop"] > 1000 else None)
            self.maybe_close()
            done = sum(1 for j in self.jobs.values() if j["status"] == "done")
            dnow = [[L["name"], sum(1 for (k, _), j in self.djobs.items() if k == kk and j["result"] is not None),
                     len(self.w["layers"][kk - 1]["pieces"])] for kk, L in enumerate(LAYERS) if kk > 0]
            dcount = W.get("detail_counts") or [len([n for n in N.values() if n["last"]])] + [0] * (len(LAYERS) - 1)
            levels = [dict(name=L["name"], nations=dcount[kk] if kk < len(dcount) else 0,
                           done=(done if kk == 0 else dnow[kk - 1][1]), pieces=(len(self.jobs) if kk == 0 else dnow[kk - 1][2]))
                      for kk, L in enumerate(LAYERS)]
            # (spot-checked pieces count once they're settled)
            ev = [[x[1], x[3], x[4], x[5]] for x in W["events"][-40:]][::-1]     # no country codes: names only
            last = W["world_series"][-1] if W["world_series"] else None
            return dict(date=self.date(), warming=[W["epoch"], W["warmup"]] if W["epoch"] < W.get("warmup", 0) else None, epoch=W["epoch"], start=W.get("start"), version=W.get("version"), month_secs=self.month_secs, month_progress=[done, len(self.jobs)], scale=W["scale"],
                        people=round(sum(n["pop"] for n in N.values())), simulated=sum(n["agents"] for n in N.values()),
                        happiness=self.unruled(last[1]) if last else None, fit=W.get("happy_fit"), mig_fit=W.get("mig_fit"), conflicts=last[3] if last else 0, levels=levels,
                        simulated_detail=sum(n.get("detail_agents", n["agents"]) if n.get("detail") else n["agents"] for n in N.values()),
                        sea=W.get("sea"), enso=round(((W.get("enso") or {}).get("x") or 0.0), 2), eras=[x[1] for x in ERAS[:(W.get("future") or {}).get("eras", 0)]],
                        projects=[[p["kind"], p["name"], p["a"], p["b"], p["state"], p["num"], p.get("via") or []] for p in W.get("projects", [])],
                        nations=nations, events=ev, county_fit=W.get("county_fit"), region_fit=W.get("region_fit"), series=[[x[0], self.unruled(x[1]), x[3], x[4]] for x in W["world_series"][-240:]], source=W.get("data", {}).get("source"))
