/**
 * Static, versioned city → metro map. Spec: specs/market-modes.md §1.2
 * (scope widened by the 2026-11-29 addendum to the top 50 metros).
 *
 * Pure and client-safe: no server imports, no I/O.
 *
 * WHAT A METRO IS. Each metro follows a census CBSA ("basis"), keyed by
 * state because postal city names repeat across states ("Glendale" is CA,
 * AZ, NY, CO and WI). Exceptions, by decision:
 *   - nyc     = the 5 boroughs only (spec open question 2), not CBSA 35620.
 *   - sf-bay  = CSA 488 core: CBSA 41860 SF–Oakland–Berkeley + CBSA 41940
 *               San Jose. San Jose is part of the Bay mode, not its own metro.
 *   - la      = CBSA 31080 (LA + Orange counties). The Inland Empire is its
 *               own metro (inland-empire, CBSA 40140).
 * The list is the supply survey's 50 (vault data/realty-us-supply-2026-11-29.tsv)
 * with San Jose folded into sf-bay, plus Hartford (the next-largest CBSA
 * the survey didn't cover) to keep 50.
 *
 * RESOLUTION ORDER (resolveMetro):
 *   1. zip5 rule  2. zip3 rule  3. (state, normalizeCity(city))  4. null
 * ZIP rules are keyed by state and only match a listing in that state.
 * zip3 rules are used only where EVERY ZIP in the prefix lies inside the
 * metro's basis area (mostly the core city's own sectional center), so they
 * can't pull in a neighbouring metro. They catch core-city listings whatever
 * the city label (Queens neighbourhood names, LA's "Woodland Hills",
 * Cincinnati's "Green Township", the junk value "Ny") and settle name
 * clashes: "San Carlos"/"Mission Hills" in San Diego (921xx) vs the Peninsula
 * San Carlos and LA's Mission Hills; "Brentwood" in LA (90049) vs Brentwood
 * in Contra Costa.
 *
 * CITY NAMES are postal city values as the provider emits them. Spelling
 * variants (Saint/St, Mount/Mt, O'Fallon/O Fallon) are listed explicitly,
 * never inferred. normalizeCity handles case, diacritics, apostrophes,
 * punctuation and spacing only.
 *
 * INVARIANTS (tested): a (state, city) pair and a (state, zip) rule belong to
 * at most one metro; every metro has a basis and at least one city.
 *
 * PROVIDER SLUG QUIRKS (supply survey, 2026-11-29, for-sale totalRecords in
 * the core-city slug alone): Orlando 75, Philadelphia 41, Detroit 314,
 * Raleigh 437. Those core slugs under-report, so M4 sweeps must also pull
 * suburb slugs; the suburb lists below are what make those metros fillable.
 * Earlier quirks (spec §0): city:ca_oakland returned Lebanon, TN listings;
 * city:ny_new_york returns no Queens-labelled rows (Queens comes back under
 * neighbourhood names, caught here by zip3 113/114/116 and the name list).
 *
 * Unmapped cities resolve to null and stay in the state + nationwide pools.
 * scripts/market-report.ts lists them so the map can grow.
 *
 * Bump METRO_MAP_VERSION on ANY change below (the fingerprint test enforces
 * it), then run backfill-metro --apply after deploy (M2+).
 */
import type { StateCode } from "./states";

export const METRO_MAP_VERSION = 1;

/** Ordered roughly by CBSA population (2020 census). */
export const METRO_IDS = [
  "nyc", "la", "chicago", "dfw", "houston", "washington-dc", "philadelphia",
  "atlanta", "miami", "phoenix", "boston", "inland-empire", "sf-bay", "detroit",
  "seattle", "minneapolis", "san-diego", "tampa", "denver", "baltimore",
  "st-louis", "orlando", "charlotte", "san-antonio", "portland", "sacramento",
  "pittsburgh", "austin", "las-vegas", "cincinnati", "kansas-city", "columbus",
  "indianapolis", "cleveland", "nashville", "virginia-beach", "jacksonville",
  "providence", "milwaukee", "raleigh", "oklahoma-city", "memphis", "richmond",
  "louisville", "new-orleans", "salt-lake-city", "hartford", "buffalo",
  "honolulu", "boise",
] as const;

export type MetroId = (typeof METRO_IDS)[number];

export interface MetroDef {
  /** Display name, e.g. "Dallas–Fort Worth". */
  name: string;
  /** Compact label for chips/badges, e.g. "DFW". */
  shortName: string;
  /** Which census area it follows (and any deliberate deviation). */
  basis: string;
  /** Postal city values, keyed by state. */
  cities: Partial<Record<StateCode, readonly string[]>>;
  /** 3-digit ZIP prefixes wholly inside the basis area, keyed by state. */
  zip3?: Partial<Record<StateCode, readonly string[]>>;
  /** Exact 5-digit ZIPs, keyed by state (for prefixes that straddle). */
  zip5?: Partial<Record<StateCode, readonly string[]>>;
}

/** Split a comma/newline separated list. Keeps the map below readable. */
function L(list: string): readonly string[] {
  return list.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
}

export const METROS: Record<MetroId, MetroDef> = {
  nyc: {
    name: "New York City",
    shortName: "NYC",
    basis: "NYC proper, the 5 boroughs (core of CBSA 35620). Jersey City, Hoboken, Newark, Yonkers and Westchester stay out (spec open question 2).",
    // 112 = Brooklyn, 113/114/116 = Queens, 111 = Long Island City. 110 is
    // Nassau except 11004/11005 (Glen Oaks / Floral Park, Queens), so Floral
    // Park and Bellerose resolve by ZIP only: both straddle Nassau County.
    zip3: { NY: L("100, 101, 102, 103, 104, 111, 112, 113, 114, 116") },
    zip5: { NY: L("11004, 11005") },
    cities: {
      NY: L(`
        New York, New York City, Manhattan, Brooklyn, Bronx, The Bronx, Staten Island, Queens,
        Astoria, Long Island City, Flushing, Jamaica, Jamaica Estates, Forest Hills, Bayside,
        Ridgewood, Jackson Heights, Elmhurst, East Elmhurst, Corona, Woodside, Sunnyside,
        Maspeth, Middle Village, Glendale, Rego Park, Kew Gardens, Richmond Hill,
        South Richmond Hill, Ozone Park, South Ozone Park, Howard Beach, Woodhaven,
        Fresh Meadows, Whitestone, College Point, Little Neck, Douglaston, Oakland Gardens,
        Hollis, Queens Village, Saint Albans, St Albans, Cambria Heights, Laurelton, Rosedale,
        Springfield Gardens, Far Rockaway, Arverne, Rockaway Park, Rockaway Beach,
        Belle Harbor, Breezy Point, Briarwood, Glen Oaks`),
    },
  },

  la: {
    name: "Los Angeles",
    shortName: "LA",
    basis: "CBSA 31080 Los Angeles–Long Beach–Anaheim (LA + Orange counties). Inland Empire (CBSA 40140) and Ventura County excluded.",
    // All LA/Orange County prefixes. Excluded on purpose: 913 (includes
    // Ventura County's Thousand Oaks/Newbury Park), 917 (includes San
    // Bernardino County's Ontario/Chino/Upland), 928 (includes Riverside
    // County's Corona/Norco), 935 (includes Kern County).
    zip3: { CA: L("900, 902, 903, 904, 905, 906, 907, 908, 910, 911, 912, 914, 915, 916, 918, 926, 927") },
    cities: {
      CA: L(`
        Los Angeles, East Los Angeles, West Los Angeles, County Los Angeles,
        Woodland Hills, Encino, Sherman Oaks, Studio City, Tarzana, Granada Hills, Chatsworth,
        Porter Ranch, Northridge, Reseda, Van Nuys, North Hollywood, Valley Village, Valley Glen,
        Toluca Lake, Universal City, Sun Valley, Sunland, Tujunga, Panorama City, Mission Hills,
        North Hills, Arleta, Pacoima, Sylmar, Lake Balboa, Winnetka, Canoga Park, West Hills,
        San Pedro, Wilmington, Harbor City, Venice, Playa del Rey, Playa Vista, Pacific Palisades,
        Westchester, Eagle Rock, Highland Park, Hollywood, Marina del Rey, Ladera Heights, View Park,
        Long Beach, Pasadena, Glendale, Burbank, Santa Monica, Beverly Hills, West Hollywood,
        Culver City, Torrance, Redondo Beach, Manhattan Beach, Hermosa Beach, Palos Verdes Estates,
        Palos Verdes Peninsula, Rancho Palos Verdes, Rolling Hills, Rolling Hills Estates, Lomita,
        El Segundo, Inglewood, Hawthorne, Lawndale, Gardena, Carson, Compton, Lakewood, Signal Hill,
        Downey, Norwalk, Whittier, Cerritos, Artesia, Hawaiian Gardens, Bellflower, Paramount,
        Lynwood, South Gate, Huntington Park, Bell, Bell Gardens, Cudahy, Maywood, Vernon, Commerce,
        Montebello, Pico Rivera, Santa Fe Springs, La Mirada, La Habra Heights, Monterey Park,
        Alhambra, San Gabriel, San Marino, South Pasadena, Arcadia, Monrovia, Duarte, Bradbury,
        Sierra Madre, Altadena, La Cañada Flintridge, La Crescenta, Montrose, Temple City,
        Rosemead, El Monte, South El Monte, Baldwin Park, Irwindale, La Puente, Valinda,
        City of Industry, Covina, West Covina, Azusa, Glendora, San Dimas, La Verne, Claremont,
        Pomona, Diamond Bar, Walnut, Hacienda Heights, Rowland Heights, Calabasas, Agoura Hills,
        Westlake Village, Malibu, Topanga, Santa Clarita, Valencia, Stevenson Ranch, Castaic,
        Newhall, Saugus, Canyon Country, San Fernando, Lancaster, Palmdale, Quartz Hill, Acton,
        Agua Dulce, Littlerock, Lake Los Angeles, Avalon,
        Anaheim, Santa Ana, Irvine, Huntington Beach, Newport Beach, Newport Coast, Corona del Mar,
        Costa Mesa, Fullerton, Orange, Villa Park, Garden Grove, Tustin, Mission Viejo,
        Laguna Beach, Laguna Niguel, Laguna Hills, Laguna Woods, Lake Forest, Foothill Ranch,
        San Clemente, Dana Point, Capistrano Beach, San Juan Capistrano, Yorba Linda, Brea,
        Placentia, La Habra, Buena Park, La Palma, Cypress, Stanton, Westminster, Midway City,
        Fountain Valley, Seal Beach, Sunset Beach, Los Alamitos, Rossmoor, Aliso Viejo,
        Rancho Santa Margarita, Ladera Ranch, Rancho Mission Viejo, Coto de Caza, Trabuco Canyon,
        Silverado`),
    },
  },

  chicago: {
    name: "Chicago",
    shortName: "Chicago",
    basis: "CBSA 16980 Chicago–Naperville–Elgin (IL: Cook, DuPage, Kane, Kendall, Lake, McHenry, Will, DeKalb, Grundy; IN: Lake, Porter, Jasper, Newton; WI: Kenosha).",
    zip3: { IL: L("606, 607, 608") },
    cities: {
      IL: L(`
        Chicago, Evanston, Skokie, Oak Park, River Forest, Cicero, Berwyn, Oak Lawn, Orland Park,
        Orland Hills, Tinley Park, Palos Heights, Palos Park, Palos Hills, Hickory Hills, Burbank,
        Evergreen Park, Blue Island, Calumet City, Lansing, Dolton, Harvey, Homewood, Flossmoor,
        Olympia Fields, Matteson, Park Forest, Chicago Heights, Lynwood, Glenwood, South Holland,
        Crestwood, Midlothian, Oak Forest, Mokena, Frankfort, New Lenox, Lockport, Homer Glen,
        Lemont, Joliet, Plainfield, Romeoville, Bolingbrook, Naperville, Aurora, Oswego,
        Montgomery, Yorkville, Plano, Sugar Grove, North Aurora, Batavia, Geneva, Saint Charles,
        St Charles, Elburn, Campton Hills, Elgin, South Elgin, Bartlett, Streamwood, Hanover Park,
        Schaumburg, Hoffman Estates, Palatine, Arlington Heights, Rolling Meadows, Mount Prospect,
        Prospect Heights, Des Plaines, Park Ridge, Niles, Morton Grove, Lincolnwood, Glenview,
        Northbrook, Wilmette, Winnetka, Kenilworth, Glencoe, Northfield, Highland Park, Deerfield,
        Lake Forest, Lake Bluff, Libertyville, Mundelein, Vernon Hills, Buffalo Grove, Wheeling,
        Lincolnshire, Long Grove, Lake Zurich, Barrington, Barrington Hills, Inverness, Algonquin,
        Crystal Lake, Cary, McHenry, Woodstock, Huntley, Lake in the Hills, Gurnee, Waukegan,
        North Chicago, Zion, Round Lake, Grayslake, Antioch, Fox Lake, Elk Grove Village, Itasca,
        Wood Dale, Bensenville, Addison, Elmhurst, Villa Park, Lombard, Glen Ellyn, Wheaton,
        Carol Stream, Glendale Heights, Bloomingdale, Roselle, Winfield, West Chicago, Warrenville,
        Lisle, Downers Grove, Westmont, Clarendon Hills, Hinsdale, Oak Brook, Oakbrook Terrace,
        Darien, Willowbrook, Burr Ridge, Western Springs, La Grange, La Grange Park, Countryside,
        Brookfield, Riverside, North Riverside, Forest Park, Maywood, Melrose Park, Franklin Park,
        Schiller Park, Elmwood Park, River Grove, Norridge, Harwood Heights, Westchester, Hillside,
        Bellwood, Broadview, Summit, Justice, Bridgeview, Alsip, Worth, Chicago Ridge, Hometown,
        Shorewood, Minooka, Channahon, Morris, Manhattan, Peotone, Monee, University Park, Crete,
        Steger, Beecher, Wilmington, Braidwood, DeKalb, Sycamore, Genoa, Sandwich, Carpentersville,
        East Dundee, West Dundee, Hampshire, Pingree Grove, Gilberts, Wayne`),
      IN: L(`
        Gary, Hammond, East Chicago, Whiting, Highland, Munster, Griffith, Schererville, Dyer,
        Saint John, St John, Crown Point, Merrillville, Hobart, Lake Station, Cedar Lake, Lowell,
        Valparaiso, Portage, Chesterton, Porter, Hebron, Kouts, Rensselaer, DeMotte, Wheatfield`),
      WI: L("Kenosha, Pleasant Prairie, Twin Lakes, Paddock Lake, Salem, Bristol, Somers, Silver Lake"),
    },
  },

  dfw: {
    name: "Dallas–Fort Worth",
    shortName: "DFW",
    basis: "CBSA 19100 Dallas–Fort Worth–Arlington.",
    zip3: { TX: L("752, 761") },
    cities: {
      TX: L(`
        Dallas, Fort Worth, Ft Worth, Arlington, Plano, Irving, Garland, Frisco, McKinney,
        Grand Prairie, Denton, Mesquite, Carrollton, Richardson, Lewisville, Allen, Flower Mound,
        North Richland Hills, Mansfield, Rowlett, Euless, DeSoto, Grapevine, Bedford, Cedar Hill,
        Wylie, Keller, Coppell, Rockwall, Haltom City, The Colony, Burleson, Hurst, Little Elm,
        Lancaster, Duncanville, Southlake, Prosper, Celina, Anna, Melissa, Princeton, Forney,
        Terrell, Kaufman, Waxahachie, Midlothian, Ennis, Red Oak, Weatherford, Aledo, Azle,
        Granbury, Saginaw, Haslet, Roanoke, Trophy Club, Westlake, Colleyville, Watauga, Benbrook,
        White Settlement, Crowley, Everman, Forest Hill, Kennedale, Lake Worth, River Oaks,
        Richland Hills, Sachse, Murphy, Parker, Lucas, Fairview, Lavon, Royse City, Fate, Heath,
        Sunnyvale, Seagoville, Balch Springs, Hutchins, Wilmer, Glenn Heights, Ovilla,
        Highland Park, University Park, Addison, Farmers Branch, Highland Village, Lantana, Argyle,
        Corinth, Lake Dallas, Hickory Creek, Aubrey, Sanger, Pilot Point, Justin, Northlake, Ponder,
        Decatur, Bridgeport, Rhome, Greenville, Cleburne, Joshua, Alvarado, Godley, Keene, Venus,
        Crandall`),
    },
  },

  houston: {
    name: "Houston",
    shortName: "Houston",
    basis: "CBSA 26420 Houston–Pasadena–The Woodlands.",
    zip3: { TX: L("770") },
    cities: {
      TX: L(`
        Houston, Pasadena, Pearland, League City, Sugar Land, Baytown, Conroe, Missouri City,
        The Woodlands, Spring, Katy, Cypress, Humble, Kingwood, Atascocita, Tomball, Magnolia,
        Montgomery, Willis, New Caney, Porter, Splendora, Shenandoah, Friendswood, Webster,
        Seabrook, Kemah, Dickinson, Texas City, La Marque, Galveston, Santa Fe, Hitchcock, Alvin,
        Manvel, Angleton, Lake Jackson, Clute, Freeport, Rosharon, Iowa Colony, Fresno, Richmond,
        Rosenberg, Fulshear, Needville, Stafford, Bellaire, West University Place, Meadows Place,
        Jersey Village, Deer Park, La Porte, South Houston, Galena Park, Channelview, Crosby,
        Huffman, Highlands, Hockley, Waller, Hempstead, Prairie View, Brookshire, Sealy,
        Bellville, Dayton, Liberty, Cleveland, Mont Belvieu, Anahuac, Bacliff, San Leon`),
    },
  },

  "washington-dc": {
    name: "Washington, DC",
    shortName: "DC metro",
    basis: "CBSA 47900 Washington–Arlington–Alexandria (DC, Northern Virginia, suburban Maryland, Jefferson County WV).",
    zip3: { DC: L("200, 202, 203, 204, 205") },
    cities: {
      DC: L("Washington"),
      VA: L(`
        Arlington, Alexandria, Fairfax, Fairfax Station, Falls Church, McLean, Vienna, Oakton,
        Dunn Loring, Reston, Herndon, Great Falls, Chantilly, Centreville, Clifton, Burke,
        Springfield, Annandale, Lorton, Fort Belvoir, Woodbridge, Occoquan, Dumfries, Triangle,
        Quantico, Manassas, Manassas Park, Gainesville, Haymarket, Bristow, Nokesville, Ashburn,
        Leesburg, Sterling, Purcellville, Hamilton, Lovettsville, Round Hill, Middleburg, Aldie,
        South Riding, Brambleton, Dulles, Stafford, Fredericksburg, Spotsylvania, Warrenton,
        Front Royal, Culpeper`),
      MD: L(`
        Silver Spring, Bethesda, Chevy Chase, Rockville, Gaithersburg, Germantown, Potomac,
        North Potomac, Kensington, Wheaton, Olney, Takoma Park, Hyattsville, College Park,
        Greenbelt, Bowie, Laurel, Upper Marlboro, Brentwood, Mount Rainier, Riverdale,
        Riverdale Park, Bladensburg, Cheverly, Lanham, Glenn Dale, Beltsville, Capitol Heights,
        District Heights, Suitland, Temple Hills, Oxon Hill, Fort Washington, Clinton, Accokeek,
        Brandywine, Waldorf, La Plata, White Plains, Indian Head, Frederick, Urbana, Middletown,
        Walkersville, Thurmont, Damascus, Clarksburg, Boyds, Poolesville, Burtonsville,
        Spencerville, Ashton, Sandy Spring, Brookeville, Derwood, Montgomery Village,
        Prince Frederick, Chesapeake Beach, North Beach, Huntingtown, Dunkirk, Owings, Lusby,
        Solomons`),
      WV: L("Charles Town, Harpers Ferry, Ranson, Shepherdstown"),
    },
  },

  philadelphia: {
    name: "Philadelphia",
    shortName: "Philly",
    basis: "CBSA 37980 Philadelphia–Camden–Wilmington (PA: Philadelphia, Bucks, Chester, Delaware, Montgomery; NJ: Burlington, Camden, Gloucester, Salem; DE: New Castle; MD: Cecil). Core slug quirk: city:pa_philadelphia reported only 41 for sale.",
    zip3: { PA: L("191") },
    cities: {
      PA: L(`
        Philadelphia, Abington, Ambler, Ardmore, Bala Cynwyd, Bensalem, Blue Bell, Bristol,
        Broomall, Bryn Mawr, Chalfont, Cheltenham, Chester, Collegeville, Conshohocken, Coatesville,
        Doylestown, Downingtown, Drexel Hill, Elkins Park, Exton, Fort Washington, Gladwyne,
        Glenside, Harleysville, Hatboro, Haverford, Havertown, Horsham, Huntingdon Valley,
        Jenkintown, Kennett Square, King of Prussia, Lafayette Hill, Lansdale, Langhorne,
        Levittown, Malvern, Media, Morrisville, Narberth, New Hope, Newtown, Newtown Square,
        Norristown, North Wales, Oreland, Paoli, Perkasie, Phoenixville, Plymouth Meeting,
        Pottstown, Quakertown, Radnor, Richboro, Royersford, Schwenksville, Souderton,
        Southampton, Springfield, Swarthmore, Telford, Upper Darby, Villanova, Warminster,
        Warrington, Wayne, West Chester, Willow Grove, Wyncote, Wynnewood, Yardley, Aston,
        Boothwyn, Glen Mills, Chadds Ford, Ridley Park, Folcroft, Sharon Hill, Lansdowne, Yeadon,
        Darby, Collingdale, Clifton Heights, Glenolden, Prospect Park, Norwood, Morton,
        Wallingford, Rosemont, Berwyn, Devon, Chester Springs, Spring City, Oxford, West Grove,
        Avondale, Parkesburg, Honey Brook, Glenmoore, Gilbertsville, Red Hill, Pennsburg,
        Feasterville Trevose, Trevose, Fairless Hills, Holland, Furlong, Jamison, Dresher,
        Maple Glen, Erdenheim, Flourtown, Wyndmoor, Roslyn, Rydal, Meadowbrook, Melrose Park,
        Merion Station, Penn Valley, Bridgeport, East Norriton, Eagleville, Audubon, Oaks,
        Skippack, Worcester`),
      NJ: L(`
        Camden, Cherry Hill, Haddonfield, Haddon Heights, Collingswood, Voorhees, Marlton,
        Mount Laurel, Moorestown, Medford, Burlington, Willingboro, Cinnaminson, Delran, Palmyra,
        Riverton, Maple Shade, Pennsauken, Bellmawr, Gloucester City, Audubon, Oaklyn, Westmont,
        Lindenwold, Berlin, Sicklerville, Williamstown, Glassboro, Pitman, Mullica Hill, Woodbury,
        Deptford, West Deptford, Sewell, Turnersville, Blackwood, Swedesboro, Logan Township,
        Mickleton, Paulsboro, Bordentown, Mount Holly, Lumberton, Hainesport, Pemberton,
        Browns Mills, Southampton, Tabernacle, Shamong, Delanco, Edgewater Park, Florence,
        Riverside, Gibbsboro, Somerdale, Stratford, Clementon, Pine Hill, Atco, Magnolia,
        Barrington, Runnemede, Mount Ephraim, Brooklawn, Pennsville, Salem, Carneys Point,
        Penns Grove, Woodstown, Elmer`),
      DE: L(`
        Wilmington, Newark, New Castle, Bear, Middletown, Hockessin, Claymont, Townsend, Odessa,
        Greenville, Montchanin, Yorklyn, Delaware City, Saint Georges`),
      MD: L("Elkton, North East, Rising Sun, Perryville, Chesapeake City, Port Deposit, Cecilton, Earleville, Conowingo"),
    },
  },

  atlanta: {
    name: "Atlanta",
    shortName: "Atlanta",
    basis: "CBSA 12060 Atlanta–Sandy Springs–Roswell.",
    zip3: { GA: L("303") },
    cities: {
      GA: L(`
        Atlanta, Sandy Springs, Roswell, Johns Creek, Alpharetta, Milton, Marietta, Smyrna,
        Kennesaw, Acworth, Woodstock, Canton, Cumming, Duluth, Suwanee, Lawrenceville,
        Snellville, Lilburn, Norcross, Peachtree Corners, Berkeley Lake, Buford, Sugar Hill,
        Dacula, Grayson, Loganville, Decatur, Tucker, Stone Mountain, Lithonia, Redan, Conyers,
        Covington, Stockbridge, McDonough, Hampton, Locust Grove, Jonesboro, Morrow, Rex,
        Ellenwood, Riverdale, Forest Park, College Park, East Point, Hapeville, Union City,
        Fairburn, Palmetto, South Fulton, Chattahoochee Hills, Douglasville, Lithia Springs,
        Austell, Powder Springs, Mableton, Dallas, Hiram, Villa Rica, Temple, Carrollton, Newnan,
        Sharpsburg, Senoia, Peachtree City, Fayetteville, Tyrone, Griffin, Monroe, Social Circle,
        Winder, Auburn, Braselton, Hoschton, Dawsonville, Ball Ground, Holly Springs, Waleska,
        Cartersville, Adairsville, Emerson, Euharlee, Jasper, Dunwoody, Brookhaven, Chamblee,
        Doraville, Clarkston, Avondale Estates, Scottdale, Mountain Park`),
    },
  },

  miami: {
    name: "Miami",
    shortName: "Miami",
    basis: "CBSA 33100 Miami–Fort Lauderdale–West Palm Beach (Miami-Dade, Broward, Palm Beach).",
    zip3: { FL: L("331, 333") },
    cities: {
      FL: L(`
        Miami, Miami Beach, North Miami, North Miami Beach, Miami Gardens, Miami Lakes,
        Miami Shores, Miami Springs, Hialeah, Hialeah Gardens, Doral, Coral Gables, South Miami,
        Pinecrest, Palmetto Bay, Cutler Bay, Homestead, Florida City, Key Biscayne, Aventura,
        Sunny Isles Beach, Bal Harbour, Surfside, Bay Harbor Islands, North Bay Village, El Portal,
        Opa-locka, Sweetwater, Medley, Virginia Gardens, West Miami,
        Fort Lauderdale, Ft Lauderdale, Hollywood, Pembroke Pines, Miramar, Coral Springs,
        Pompano Beach, Davie, Plantation, Sunrise, Weston, Deerfield Beach, Lauderhill, Tamarac,
        Margate, Coconut Creek, North Lauderdale, Lauderdale Lakes, Lauderdale by the Sea,
        Oakland Park, Wilton Manors, Lighthouse Point, Hallandale Beach, Dania Beach, Dania,
        Cooper City, Southwest Ranches, Parkland, Hillsboro Beach, Pembroke Park, West Park,
        West Palm Beach, Palm Beach, Palm Beach Gardens, Boca Raton, Delray Beach, Boynton Beach,
        Lake Worth, Lake Worth Beach, Jupiter, Juno Beach, Tequesta, Wellington, Royal Palm Beach,
        Loxahatchee, Greenacres, Lantana, Riviera Beach, North Palm Beach, Palm Beach Shores,
        Singer Island, Highland Beach, Gulf Stream, Ocean Ridge, Manalapan, Palm Springs,
        Belle Glade, Pahokee, Westlake, Lake Park, Hypoluxo`),
    },
  },

  phoenix: {
    name: "Phoenix",
    shortName: "Phoenix",
    basis: "CBSA 38060 Phoenix–Mesa–Chandler (Maricopa + Pinal). Pinal towns on the Tucson side (Oracle, SaddleBrooke) left unmapped on purpose.",
    zip3: { AZ: L("850") },
    cities: {
      AZ: L(`
        Phoenix, Mesa, Chandler, Gilbert, Glendale, Scottsdale, Peoria, Tempe, Surprise, Goodyear,
        Avondale, Buckeye, Queen Creek, San Tan Valley, Maricopa, Casa Grande, Apache Junction,
        Gold Canyon, Fountain Hills, Paradise Valley, Cave Creek, Carefree, Anthem, New River,
        Sun City, Sun City West, Sun Lakes, El Mirage, Youngtown, Litchfield Park, Tolleson, Laveen,
        Waddell, Wittmann, Tonopah, Gila Bend, Wickenburg, Rio Verde, Florence, Coolidge, Eloy,
        Arizona City, Superior, Stanfield, Morristown`),
    },
  },

  boston: {
    name: "Boston",
    shortName: "Boston",
    basis: "CBSA 14460 Boston–Cambridge–Newton (MA: Suffolk, Norfolk, Plymouth, Middlesex, Essex; NH: Rockingham, Strafford). Bristol County MA is in Providence.",
    zip3: { MA: L("021, 022, 024") },
    cities: {
      MA: L(`
        Boston, Dorchester, Roxbury, Jamaica Plain, South Boston, East Boston, Charlestown,
        Brighton, Allston, West Roxbury, Roslindale, Hyde Park, Mattapan, Chestnut Hill,
        Cambridge, Somerville, Brookline, Newton, Newton Center, Newtonville, West Newton,
        Auburndale, Waban, Newton Highlands, Newton Lower Falls, Newton Upper Falls, Quincy, Lynn,
        Malden, Medford, Waltham, Watertown, Arlington, Belmont, Lexington, Winchester, Woburn,
        Burlington, Lowell, Chelmsford, Billerica, Tewksbury, Dracut, Wilmington, Reading,
        Wakefield, Stoneham, Melrose, Saugus, Revere, Chelsea, Everett, Winthrop, Salem, Beverly,
        Peabody, Danvers, Marblehead, Swampscott, Nahant, Gloucester, Rockport, Ipswich,
        Newburyport, Amesbury, Haverhill, Methuen, Lawrence, Andover, North Andover, Wellesley,
        Needham, Dedham, Westwood, Norwood, Milton, Braintree, Weymouth, Hingham, Hull, Cohasset,
        Scituate, Marshfield, Duxbury, Plymouth, Kingston, Pembroke, Hanover, Norwell, Rockland,
        Abington, Whitman, Brockton, Bridgewater, East Bridgewater, West Bridgewater, Stoughton,
        Canton, Randolph, Holbrook, Avon, Sharon, Walpole, Foxborough, Foxboro, Wrentham,
        Plainville, Franklin, Medway, Millis, Norfolk, Medfield, Dover, Sherborn, Natick,
        Framingham, Sudbury, Wayland, Weston, Lincoln, Concord, Acton, Maynard, Stow, Hudson,
        Marlborough, Ashland, Hopkinton, Holliston, Bedford, Carlisle, Westford, Littleton,
        Groton, Pepperell, Townsend, Ayer, Shirley, Dunstable, Tyngsborough, Lynnfield, Middleton,
        Topsfield, Boxford, Georgetown, Groveland, Merrimac, West Newbury, Newbury, Rowley,
        Hamilton, Wenham, Manchester-by-the-Sea, Halifax, Hanson, Plympton, Carver, Wareham,
        Lakeville, Middleborough, Mattapoisett, Marion, Rochester`),
      NH: L(`
        Portsmouth, Dover, Rochester, Somersworth, Exeter, Hampton, Salem, Derry, Londonderry,
        Windham, Plaistow, Atkinson, Hampstead, Raymond, Epping, Stratham, Newmarket, Durham, Rye,
        North Hampton, Seabrook, Hampton Falls, Kingston, Newton, Sandown, Danville, Chester,
        Auburn, Candia, Barrington, Farmington, Milton, New Castle, Greenland, Newington`),
    },
  },

  "inland-empire": {
    name: "Inland Empire",
    shortName: "Inland Empire",
    basis: "CBSA 40140 Riverside–San Bernardino–Ontario (Riverside + San Bernardino counties).",
    // 924 = San Bernardino city, 925 = Riverside County. 922/923 are left to
    // the name list: 922 includes Imperial County, 923 includes Inyo County.
    zip3: { CA: L("924, 925") },
    cities: {
      CA: L(`
        Riverside, San Bernardino, Ontario, Fontana, Rancho Cucamonga, Moreno Valley, Corona,
        Norco, Eastvale, Jurupa Valley, Mira Loma, Temecula, Murrieta, Menifee, Sun City, Perris,
        Hemet, San Jacinto, Lake Elsinore, Wildomar, Canyon Lake, Winchester, French Valley, Nuevo,
        Beaumont, Banning, Calimesa, Cherry Valley, Yucaipa, Redlands, Loma Linda, Highland,
        Mentone, Colton, Grand Terrace, Rialto, Bloomington, Chino, Chino Hills, Upland,
        Montclair, Victorville, Hesperia, Apple Valley, Adelanto, Barstow, Phelan, Pinon Hills,
        Oak Hills, Lucerne Valley, Big Bear Lake, Big Bear City, Lake Arrowhead, Crestline,
        Running Springs, Twin Peaks, Blue Jay, Wrightwood, Yucca Valley, Joshua Tree,
        Twentynine Palms, Palm Springs, Palm Desert, Cathedral City, Rancho Mirage, Indian Wells,
        La Quinta, Indio, Coachella, Desert Hot Springs, Thousand Palms, Bermuda Dunes, Thermal,
        Mecca, Blythe, Idyllwild, Anza, Aguanga, Homeland, Romoland, Needles`),
    },
  },

  "sf-bay": {
    name: "SF Bay Area",
    shortName: "Bay Area",
    basis: "CSA 488 core: CBSA 41860 San Francisco–Oakland–Fremont + CBSA 41940 San Jose–Sunnyvale–Santa Clara (incl. San Benito County). San Jose is part of this mode, not a separate metro. Napa, Solano, Sonoma and Santa Cruz excluded.",
    // 945/949/950 left to the name list: they include Solano/Napa, Sonoma
    // and Santa Cruz/Monterey ZIPs respectively.
    zip3: { CA: L("940, 941, 943, 944, 946, 947, 948, 951") },
    cities: {
      CA: L(`
        San Francisco, Daly City, Colma, South San Francisco, San Bruno, Millbrae, Burlingame,
        Hillsborough, San Mateo, Foster City, Belmont, San Carlos, Redwood City, Menlo Park,
        Atherton, Portola Valley, Woodside, East Palo Alto, Palo Alto, Stanford, Half Moon Bay,
        El Granada, Montara, Moss Beach, Pacifica, Brisbane, La Honda, Pescadero,
        Oakland, Berkeley, Alameda, Emeryville, Albany, Piedmont, San Leandro, San Lorenzo,
        Hayward, Castro Valley, Fremont, Union City, Newark, Dublin, Pleasanton, Livermore, Sunol,
        Richmond, El Cerrito, Kensington, San Pablo, Pinole, Hercules, Rodeo, El Sobrante,
        Crockett, Martinez, Pleasant Hill, Concord, Clayton, Walnut Creek, Lafayette, Orinda,
        Moraga, Alamo, Danville, San Ramon, Diablo, Antioch, Pittsburg, Bay Point, Oakley,
        Brentwood, Discovery Bay, Byron, Knightsen,
        San Rafael, Novato, Mill Valley, Sausalito, Larkspur, Corte Madera, Tiburon, Belvedere,
        Belvedere Tiburon, San Anselmo, Fairfax, Greenbrae, Kentfield, Ross, Stinson Beach,
        Bolinas, Point Reyes Station, Inverness, Nicasio, Lagunitas, Forest Knolls, Woodacre,
        San Jose, Santa Clara, Sunnyvale, Mountain View, Los Altos, Los Altos Hills, Cupertino,
        Campbell, Saratoga, Los Gatos, Monte Sereno, Milpitas, Morgan Hill, Gilroy, San Martin,
        Alviso, Hollister, San Juan Bautista, Tres Pinos`),
    },
  },

  detroit: {
    name: "Detroit",
    shortName: "Detroit",
    basis: "CBSA 19820 Detroit–Warren–Dearborn (Wayne, Oakland, Macomb, Livingston, Lapeer, St. Clair). Ann Arbor (Washtenaw) excluded. Core slug quirk: city:mi_detroit reported only 314 for sale.",
    zip3: { MI: L("482") },
    cities: {
      MI: L(`
        Detroit, Dearborn, Dearborn Heights, Livonia, Westland, Canton, Plymouth, Northville, Novi,
        Farmington, Farmington Hills, Southfield, Oak Park, Ferndale, Royal Oak, Berkley,
        Birmingham, Bloomfield Hills, Bloomfield Township, West Bloomfield, Troy, Clawson,
        Madison Heights, Hazel Park, Sterling Heights, Warren, Center Line, Eastpointe, Roseville,
        Saint Clair Shores, St Clair Shores, Grosse Pointe, Grosse Pointe Park,
        Grosse Pointe Farms, Grosse Pointe Woods, Grosse Pointe Shores, Harper Woods, Hamtramck,
        Highland Park, Taylor, Southgate, Wyandotte, Allen Park, Lincoln Park, Melvindale, Ecorse,
        River Rouge, Riverview, Trenton, Grosse Ile, Gibraltar, Flat Rock, Rockwood, Woodhaven,
        Brownstown, Brownstown Township, Romulus, Belleville, New Boston, Inkster, Garden City,
        Redford, Wayne, Rochester, Rochester Hills, Auburn Hills, Pontiac, Waterford, Clarkston,
        Lake Orion, Oxford, Ortonville, Holly, Highland, Milford, White Lake, Commerce Township,
        Walled Lake, Wixom, South Lyon, New Hudson, Brighton, Howell, Hartland, Fowlerville,
        Pinckney, Shelby Township, Macomb, Clinton Township, Mount Clemens, Harrison Township,
        Chesterfield, New Baltimore, Washington Township, Utica, Romeo, Armada, Richmond, Lapeer,
        Imlay City, Port Huron, Marysville, Saint Clair, St Clair, Algonac, Marine City,
        Fort Gratiot, Keego Harbor, Sylvan Lake, Orchard Lake, Beverly Hills, Bingham Farms,
        Franklin, Lathrup Village, Huntington Woods, Pleasant Ridge`),
    },
  },

  seattle: {
    name: "Seattle",
    shortName: "Seattle",
    basis: "CBSA 42660 Seattle–Tacoma–Bellevue (King, Snohomish, Pierce). Kitsap (Bainbridge Island) excluded.",
    zip3: { WA: L("981, 984") },
    cities: {
      WA: L(`
        Seattle, Bellevue, Kirkland, Redmond, Sammamish, Issaquah, Renton, Kent, Auburn,
        Federal Way, Des Moines, Burien, SeaTac, Tukwila, Normandy Park, Shoreline,
        Lake Forest Park, Kenmore, Bothell, Woodinville, Mercer Island, Medina, Clyde Hill,
        Hunts Point, Yarrow Point, Beaux Arts, Newcastle, Maple Valley, Covington, Black Diamond,
        Enumclaw, North Bend, Snoqualmie, Fall City, Carnation, Duvall, Vashon, Ravensdale,
        Algona, Pacific, Everett, Lynnwood, Edmonds, Mountlake Terrace, Mukilteo, Mill Creek,
        Brier, Marysville, Lake Stevens, Snohomish, Monroe, Arlington, Stanwood, Granite Falls,
        Sultan, Gold Bar, Tacoma, Lakewood, University Place, Fircrest, Fife, Puyallup, Sumner,
        Bonney Lake, Gig Harbor, Steilacoom, DuPont, Spanaway, Graham, Orting, Buckley, Milton,
        Edgewood, Eatonville, Roy, Lake Tapps, Ruston`),
    },
  },

  minneapolis: {
    name: "Minneapolis–St. Paul",
    shortName: "Twin Cities",
    basis: "CBSA 33460 Minneapolis–St. Paul–Bloomington (MN core counties + St. Croix and Pierce, WI).",
    zip3: { MN: L("551, 554") },
    cities: {
      MN: L(`
        Minneapolis, Saint Paul, St Paul, Bloomington, Brooklyn Park, Brooklyn Center, Plymouth,
        Maple Grove, Woodbury, Eagan, Eden Prairie, Coon Rapids, Burnsville, Blaine, Lakeville,
        Minnetonka, Apple Valley, Edina, Saint Louis Park, St Louis Park, Maplewood, Shakopee,
        Richfield, Roseville, Inver Grove Heights, Cottage Grove, Andover, Savage, Fridley,
        Oakdale, Chaska, Chanhassen, Prior Lake, Ramsey, Rosemount, Hastings, Farmington,
        Champlin, Elk River, Anoka, Golden Valley, New Hope, Crystal, Robbinsdale,
        Columbia Heights, Hopkins, Wayzata, Excelsior, Mound, Orono, Long Lake, Minnetrista,
        Victoria, Waconia, Shorewood, Stillwater, Forest Lake, Hugo, Lino Lakes, Mounds View,
        New Brighton, Arden Hills, Shoreview, White Bear Lake, Vadnais Heights, Little Canada,
        North Saint Paul, North St Paul, Mendota Heights, West Saint Paul, West St Paul,
        South Saint Paul, South St Paul, Saint Paul Park, St Paul Park, Lake Elmo, Mahtomedi,
        Ham Lake, Saint Michael, St Michael, Saint Anthony, St Anthony, Saint Francis,
        St Francis, Albertville, Otsego, Rogers, Dayton, Corcoran, Medina, Independence, Delano,
        Buffalo, Monticello, Big Lake, Belle Plaine, Jordan`),
      WI: L("Hudson, River Falls, New Richmond, Somerset, Prescott, Ellsworth, Baldwin, Roberts"),
    },
  },

  "san-diego": {
    name: "San Diego",
    shortName: "San Diego",
    basis: "CBSA 41740 San Diego–Chula Vista–Carlsbad (San Diego County).",
    // 919/920/921 are all San Diego County. They also settle the county's
    // name clashes with LA/Bay: San Carlos and Mission Hills (921xx).
    zip3: { CA: L("919, 920, 921") },
    cities: {
      CA: L(`
        San Diego, Chula Vista, Oceanside, Escondido, Carlsbad, El Cajon, Vista, San Marcos,
        Encinitas, National City, La Mesa, Santee, Poway, Imperial Beach, Lemon Grove, Coronado,
        Solana Beach, Del Mar, La Jolla, Rancho Santa Fe, Cardiff, Cardiff by the Sea, Leucadia,
        Olivenhain, Fallbrook, Bonsall, Valley Center, Ramona, Lakeside, Alpine, Spring Valley,
        Bonita, Jamul, Julian, Borrego Springs, Pine Valley, Descanso, Campo, Pauma Valley,
        San Ysidro, Point Loma, Rancho San Diego, La Presa, Casa de Oro`),
    },
  },

  tampa: {
    name: "Tampa Bay",
    shortName: "Tampa Bay",
    basis: "CBSA 45300 Tampa–St. Petersburg–Clearwater (Hillsborough, Pinellas, Pasco, Hernando).",
    zip3: { FL: L("336, 337") },
    cities: {
      FL: L(`
        Tampa, Saint Petersburg, St Petersburg, Clearwater, Clearwater Beach, Largo,
        Pinellas Park, Seminole, Dunedin, Palm Harbor, Tarpon Springs, Oldsmar, Safety Harbor,
        Belleair, Belleair Bluffs, Belleair Beach, Indian Rocks Beach, Indian Shores,
        Madeira Beach, Treasure Island, Saint Pete Beach, St Pete Beach, Gulfport, Kenneth City,
        South Pasadena, Redington Beach, North Redington Beach, Redington Shores, Tierra Verde,
        Brandon, Riverview, Valrico, Seffner, Plant City, Dover, Thonotosassa, Lithia,
        Apollo Beach, Ruskin, Sun City Center, Wimauma, Gibsonton, Mango, Temple Terrace, Lutz,
        Land O' Lakes, Odessa, Wesley Chapel, Zephyrhills, Dade City, San Antonio,
        New Port Richey, Port Richey, Holiday, Hudson, Trinity, Spring Hill, Brooksville,
        Weeki Wachee, Town 'n' Country`),
    },
  },

  denver: {
    name: "Denver",
    shortName: "Denver",
    basis: "CBSA 19740 Denver–Aurora–Centennial. Boulder (CBSA 14500: Boulder, Louisville, Superior, Lafayette) excluded.",
    zip3: { CO: L("802") },
    cities: {
      CO: L(`
        Denver, Aurora, Lakewood, Thornton, Arvada, Westminster, Centennial, Highlands Ranch,
        Littleton, Englewood, Castle Rock, Castle Pines, Parker, Lone Tree, Greenwood Village,
        Cherry Hills Village, Commerce City, Brighton, Northglenn, Federal Heights, Broomfield,
        Wheat Ridge, Golden, Edgewater, Morrison, Evergreen, Conifer, Bailey, Kittredge,
        Indian Hills, Idaho Springs, Georgetown, Black Hawk, Central City, Elizabeth, Kiowa,
        Sedalia, Larkspur, Franktown, Bennett, Strasburg, Watkins, Byers, Henderson, Sheridan,
        Glendale, Foxfield`),
    },
  },

  baltimore: {
    name: "Baltimore",
    shortName: "Baltimore",
    basis: "CBSA 12580 Baltimore–Columbia–Towson. Laurel and Prince George's County are in washington-dc.",
    zip3: { MD: L("212") },
    cities: {
      MD: L(`
        Baltimore, Towson, Columbia, Ellicott City, Catonsville, Dundalk, Essex, Parkville,
        Perry Hall, Pikesville, Owings Mills, Reisterstown, Randallstown, Windsor Mill,
        Lutherville, Lutherville Timonium, Timonium, Cockeysville, Hunt Valley, Sparks, Glen Arm,
        Kingsville, Middle River, Nottingham, Rosedale, White Marsh, Halethorpe, Arbutus,
        Lansdowne, Brooklyn Park, Glen Burnie, Pasadena, Severna Park, Arnold, Annapolis, Crofton,
        Gambrills, Odenton, Severn, Hanover, Millersville, Crownsville, Davidsonville, Edgewater,
        Riva, Mayo, Shady Side, Deale, Churchton, Harwood, Lothian, Linthicum,
        Linthicum Heights, Jessup, Elkridge, Fulton, Clarksville, Highland, Woodbine, Sykesville,
        Eldersburg, Westminster, Hampstead, Manchester, Taneytown, New Windsor, Finksburg,
        Union Bridge, Bel Air, Aberdeen, Havre de Grace, Edgewood, Joppa, Abingdon, Fallston,
        Forest Hill, Jarrettsville, Street, Whiteford, Pylesville, Darlington, Churchville,
        Stevensville, Chester, Grasonville, Centreville, Queenstown, Sudlersville, Church Hill`),
    },
  },

  "st-louis": {
    name: "St. Louis",
    shortName: "St. Louis",
    basis: "CBSA 41180 St. Louis (MO: St. Louis city/county, St. Charles, Jefferson, Franklin, Lincoln, Warren; IL: Madison, St. Clair, Monroe, Jersey, Macoupin, Clinton, Bond, Calhoun).",
    zip3: { MO: L("631") },
    cities: {
      MO: L(`
        Saint Louis, St Louis, Chesterfield, Florissant, O'Fallon, O Fallon, Saint Charles,
        St Charles, Saint Peters, St Peters, Wentzville, Lake Saint Louis, Lake St Louis,
        Kirkwood, Webster Groves, Clayton, University City, Ballwin, Ellisville, Wildwood,
        Manchester, Town and Country, Creve Coeur, Maryland Heights, Hazelwood, Bridgeton,
        Ferguson, Brentwood, Maplewood, Richmond Heights, Ladue, Frontenac, Des Peres,
        Sunset Hills, Crestwood, Fenton, Arnold, Imperial, Festus, Crystal City, Herculaneum,
        De Soto, Hillsboro, High Ridge, House Springs, Barnhart, Pevely, Byrnes Mill, Affton,
        Mehlville, Oakville, Lemay, Saint Ann, St Ann, Overland, Olivette, Black Jack,
        Spanish Lake, Valley Park, Eureka, Pacific, Washington, Union, Sullivan, Troy,
        Moscow Mills, Warrenton, Wright City, Foristell, Cottleville, Dardenne Prairie,
        Weldon Spring, Defiance, Augusta, New Melle, Glencoe`),
      IL: L(`
        Belleville, O'Fallon, O Fallon, Edwardsville, Collinsville, Granite City, Alton, Godfrey,
        Glen Carbon, Maryville, Troy, Highland, Fairview Heights, Swansea, Shiloh, Mascoutah,
        Columbia, Waterloo, Millstadt, Freeburg, Lebanon, East Saint Louis, East St Louis,
        Cahokia, Dupo, Wood River, Bethalto, East Alton, Jerseyville, Carlinville, Staunton,
        Trenton, Breese, Carlyle, Greenville, Caseyville, Smithton`),
    },
  },

  orlando: {
    name: "Orlando",
    shortName: "Orlando",
    basis: "CBSA 36740 Orlando–Kissimmee–Sanford (Orange, Seminole, Osceola, Lake). Core slug quirk: city:fl_orlando reported only 75 for sale; suburbs carry this metro.",
    zip3: { FL: L("328") },
    cities: {
      FL: L(`
        Orlando, Kissimmee, Saint Cloud, St Cloud, Sanford, Winter Park, Winter Springs, Oviedo,
        Altamonte Springs, Apopka, Ocoee, Winter Garden, Windermere, Clermont, Minneola,
        Groveland, Mascotte, Montverde, Leesburg, Eustis, Tavares, Mount Dora, Lady Lake,
        Fruitland Park, Umatilla, Astatula, Howey in the Hills, Sorrento, Lake Mary, Longwood,
        Casselberry, Maitland, Eatonville, Belle Isle, Edgewood, Goldenrod, Chuluota, Geneva,
        Lake Buena Vista, Celebration, Harmony, Zellwood, Tangerine, Plymouth, Gotha, Oakland,
        Christmas, Bithlo, Yalaha, Grand Island, Paisley, Astor, Altoona`),
    },
  },

  charlotte: {
    name: "Charlotte",
    shortName: "Charlotte",
    basis: "CBSA 16740 Charlotte–Concord–Gastonia (NC: Mecklenburg, Cabarrus, Gaston, Iredell, Lincoln, Rowan, Union, Anson; SC: York, Lancaster, Chester).",
    zip3: { NC: L("282") },
    cities: {
      NC: L(`
        Charlotte, Concord, Gastonia, Huntersville, Cornelius, Davidson, Mooresville, Statesville,
        Troutman, Matthews, Mint Hill, Pineville, Indian Trail, Monroe, Waxhaw, Weddington,
        Wesley Chapel, Stallings, Marvin, Mineral Springs, Wingate, Marshville, Unionville,
        Harrisburg, Kannapolis, Midland, Mount Pleasant, Salisbury, China Grove, Landis, Rockwell,
        Belmont, Mount Holly, Cramerton, McAdenville, Lowell, Dallas, Stanley, Bessemer City,
        Cherryville, Lincolnton, Denver, Wadesboro`),
      SC: L("Rock Hill, Fort Mill, Tega Cay, Clover, York, Lake Wylie, Lancaster, Indian Land, Chester"),
    },
  },

  "san-antonio": {
    name: "San Antonio",
    shortName: "San Antonio",
    basis: "CBSA 41700 San Antonio–New Braunfels.",
    zip3: { TX: L("782") },
    cities: {
      TX: L(`
        San Antonio, New Braunfels, Schertz, Seguin, Cibolo, Converse, Universal City, Live Oak,
        Selma, Helotes, Boerne, Bulverde, Spring Branch, Canyon Lake, Garden Ridge, Leon Valley,
        Alamo Heights, Terrell Hills, Olmos Park, Windcrest, Kirby, Balcones Heights, Castle Hills,
        Shavano Park, Hollywood Park, Fair Oaks Ranch, Floresville, La Vernia, Stockdale,
        Castroville, Hondo, Devine, Lytle, Pleasanton, Jourdanton, Poteet, Somerset, Von Ormy,
        Elmendorf, Adkins, Saint Hedwig, St Hedwig, Marion, McQueeney, Bandera, Pipe Creek,
        Comfort, Lakehills, Atascosa, Macdona, China Grove`),
    },
  },

  portland: {
    name: "Portland",
    shortName: "Portland",
    basis: "CBSA 38900 Portland–Vancouver–Hillsboro (OR: Multnomah, Washington, Clackamas, Columbia, Yamhill; WA: Clark, Skamania).",
    zip3: { OR: L("972") },
    cities: {
      OR: L(`
        Portland, Gresham, Hillsboro, Beaverton, Tigard, Lake Oswego, West Linn, Oregon City,
        Milwaukie, Happy Valley, Clackamas, Tualatin, Sherwood, Wilsonville, Forest Grove,
        Cornelius, Troutdale, Fairview, Wood Village, Damascus, Boring, Sandy, Estacada, Canby,
        Molalla, Gladstone, Durham, King City, Aloha, Banks, Gaston, North Plains, Scappoose,
        Saint Helens, St Helens, Rainier, Vernonia, Clatskanie, Newberg, McMinnville, Dundee,
        Dayton, Carlton, Lafayette, Sheridan, Yamhill, Amity, Willamina, Mulino, Beavercreek,
        Corbett, Welches, Rhododendron, Government Camp`),
      WA: L("Vancouver, Camas, Washougal, Battle Ground, Ridgefield, La Center, Brush Prairie, Yacolt, Amboy, Stevenson, Carson"),
    },
  },

  sacramento: {
    name: "Sacramento",
    shortName: "Sacramento",
    basis: "CBSA 40900 Sacramento–Roseville–Folsom (Sacramento, Placer, El Dorado, Yolo).",
    zip3: { CA: L("958") },
    cities: {
      CA: L(`
        Sacramento, Elk Grove, Roseville, Rocklin, Lincoln, Folsom, Citrus Heights,
        Rancho Cordova, Carmichael, Fair Oaks, Orangevale, Antelope, North Highlands, Rio Linda,
        Elverta, Gold River, Mather, McClellan, Granite Bay, Loomis, Auburn, Penryn, Newcastle,
        Meadow Vista, Colfax, Foresthill, Sheridan, El Dorado Hills, Cameron Park,
        Shingle Springs, Placerville, Diamond Springs, Pollock Pines, Camino, Somerset,
        Georgetown, Cool, Garden Valley, El Dorado, Rescue, South Lake Tahoe, Tahoe City,
        Kings Beach, Olympic Valley, Carnelian Bay, Tahoma, West Sacramento, Davis, Woodland,
        Winters, Esparto, Wilton, Galt, Herald, Isleton, Walnut Grove, Courtland`),
    },
  },

  pittsburgh: {
    name: "Pittsburgh",
    shortName: "Pittsburgh",
    basis: "CBSA 38300 Pittsburgh (Allegheny, Armstrong, Beaver, Butler, Fayette, Washington, Westmoreland).",
    zip3: { PA: L("152") },
    cities: {
      PA: L(`
        Pittsburgh, Bethel Park, Mount Lebanon, Mt Lebanon, Upper Saint Clair, Upper St Clair,
        McKeesport, Monroeville, Wexford, Gibsonia, Allison Park, Sewickley, Coraopolis,
        Moon Township, Carnegie, Bridgeville, McMurray, Canonsburg, Washington,
        Cranberry Township, Mars, Butler, Zelienople, Evans City, Cabot, Saxonburg, Greensburg,
        Latrobe, Irwin, North Huntingdon, Murrysville, Export, Jeannette, New Kensington,
        Lower Burrell, Natrona Heights, Tarentum, Cheswick, Oakmont, Verona, Glenshaw,
        South Park, Library, Finleyville, Elizabeth, Clairton, West Mifflin, Munhall, Homestead,
        Duquesne, Beaver, Beaver Falls, Aliquippa, Ambridge, Baden, Monaca, Rochester, Uniontown,
        Connellsville, Belle Vernon, Charleroi, Monongahela, Donora, Kittanning, Ford City,
        Leechburg, Apollo, Freeport, Ligonier, Mount Pleasant, Scottdale, Delmont,
        Harrison City, Trafford, Pitcairn, Turtle Creek, Wilmerding, East Pittsburgh, Braddock,
        North Versailles, White Oak, Imperial, Oakdale, McDonald, Venetia, Eighty Four, Hickory,
        Burgettstown, Bentleyville, California, Brownsville, Perryopolis, Dunbar, Masontown,
        Sarver, Valencia, Slippery Rock, Chicora, Renfrew, Harmony`),
    },
  },

  austin: {
    name: "Austin",
    shortName: "Austin",
    basis: "CBSA 12420 Austin–Round Rock–San Marcos (Travis, Williamson, Hays, Bastrop, Caldwell).",
    zip3: { TX: L("787") },
    cities: {
      TX: L(`
        Austin, Round Rock, Cedar Park, Georgetown, Pflugerville, Leander, San Marcos, Kyle,
        Buda, Hutto, Lakeway, Bee Cave, West Lake Hills, Rollingwood, Sunset Valley, Manor,
        Elgin, Taylor, Bastrop, Smithville, Lockhart, Luling, Dripping Springs, Wimberley,
        Liberty Hill, Jarrell, Florence, Granger, Thrall, Spicewood, Lago Vista, Jonestown,
        Volente, Del Valle, Cedar Creek, Paige, Red Rock, Driftwood, Manchaca, Briarcliff,
        Point Venture, The Hills, Coupland, Weir`),
    },
  },

  "las-vegas": {
    name: "Las Vegas",
    shortName: "Las Vegas",
    basis: "CBSA 29820 Las Vegas–Henderson–North Las Vegas (Clark County).",
    zip3: { NV: L("891") },
    cities: {
      NV: L(`
        Las Vegas, Henderson, North Las Vegas, Boulder City, Mesquite, Laughlin, Overton,
        Logandale, Moapa, Indian Springs, Searchlight, Blue Diamond, Mount Charleston,
        Sandy Valley, Spring Valley, Paradise, Enterprise, Nellis AFB, Jean, Bunkerville`),
    },
  },

  cincinnati: {
    name: "Cincinnati",
    shortName: "Cincinnati",
    basis: "CBSA 17140 Cincinnati (OH: Hamilton, Butler, Warren, Clermont, Brown; KY: Boone, Kenton, Campbell, Grant, Pendleton, Gallatin, Bracken; IN: Dearborn, Ohio, Franklin).",
    // 452 is all Hamilton County / inner Clermont; it maps the township
    // values the provider emits ("Green Township", "Delhi Township") that
    // repeat elsewhere in Ohio and so aren't safe as names.
    zip3: { OH: L("452") },
    cities: {
      OH: L(`
        Cincinnati, Norwood, Blue Ash, Montgomery, Mason, West Chester, Fairfield, Hamilton,
        Middletown, Oxford, Monroe, Trenton, Lebanon, Springboro, Franklin, Waynesville, Morrow,
        Maineville, Loveland, Milford, Batavia, Amelia, Bethel, New Richmond, Goshen, Owensville,
        Williamsburg, Felicity, Georgetown, Mount Orab, Harrison, Cleves, North Bend, Miamitown,
        Addyston, Sharonville, Springdale, Forest Park, Wyoming, Reading, Lockland, Evendale,
        Glendale, Madeira, Indian Hill, Terrace Park, Mariemont, Fairfax, Cheviot, Deer Park,
        Silverton, Elmwood Place, Saint Bernard, St Bernard, North College Hill, Mount Healthy,
        Greenhills, Woodlawn, Lincoln Heights, Golf Manor, Amberley`),
      KY: L(`
        Covington, Newport, Florence, Erlanger, Independence, Fort Thomas, Fort Mitchell,
        Fort Wright, Edgewood, Union, Burlington, Hebron, Walton, Alexandria, Cold Spring,
        Highland Heights, Bellevue, Dayton, Taylor Mill, Villa Hills, Crestview Hills,
        Lakeside Park, Ludlow, Park Hills, Elsmere, Crescent Springs, Wilder, Southgate,
        Melbourne, Williamstown, Dry Ridge, Crittenden, Falmouth, Warsaw, Petersburg, Verona,
        Augusta, Brooksville`),
      IN: L("Lawrenceburg, Greendale, Aurora, Dillsboro, Bright, Guilford, Sunman, Rising Sun, Brookville, West Harrison"),
    },
  },

  "kansas-city": {
    name: "Kansas City",
    shortName: "Kansas City",
    basis: "CBSA 28140 Kansas City (MO: Jackson, Clay, Platte, Cass, Clinton, Lafayette, Ray, Bates, Caldwell; KS: Johnson, Wyandotte, Leavenworth, Miami, Linn).",
    zip3: { MO: L("641"), KS: L("661") },
    cities: {
      MO: L(`
        Kansas City, Independence, Lee's Summit, Blue Springs, Liberty, Raytown, Gladstone,
        Grandview, Belton, Raymore, Grain Valley, Oak Grove, Kearney, Smithville, Parkville,
        Platte City, Riverside, North Kansas City, Excelsior Springs, Peculiar, Harrisonville,
        Pleasant Hill, Greenwood, Lake Lotawana, Lone Jack, Buckner, Sugar Creek,
        Weatherby Lake, Lawson, Plattsburg, Lexington, Odessa, Higginsville, Richmond, Butler,
        Holt`),
      KS: L(`
        Kansas City, Overland Park, Olathe, Lenexa, Shawnee, Leawood, Prairie Village, Mission,
        Merriam, Roeland Park, Fairway, Mission Hills, Mission Woods, Westwood, Gardner,
        Spring Hill, De Soto, Edgerton, Bonner Springs, Basehor, Tonganoxie, Leavenworth,
        Lansing, Paola, Osawatomie, Louisburg, Pleasanton, Mound City, La Cygne, Linwood,
        Lake Quivira`),
    },
  },

  columbus: {
    name: "Columbus",
    shortName: "Columbus",
    basis: "CBSA 18140 Columbus, OH (Franklin, Delaware, Fairfield, Licking, Madison, Pickaway, Union, Morrow, Hocking, Perry).",
    zip3: { OH: L("432") },
    cities: {
      OH: L(`
        Columbus, Dublin, Westerville, Hilliard, Grove City, Gahanna, Reynoldsburg,
        Upper Arlington, Worthington, Bexley, Whitehall, Grandview Heights, Canal Winchester,
        Groveport, Pickerington, Lancaster, Newark, Heath, Granville, Pataskala, Johnstown,
        New Albany, Blacklick, Galloway, Lewis Center, Powell, Delaware, Sunbury, Galena,
        Marysville, Plain City, London, West Jefferson, Circleville, Ashville, Commercial Point,
        Orient, Obetz, Lockbourne, Baltimore, Carroll, Lithopolis, Etna, Kirkersville,
        Buckeye Lake, Utica, Mount Gilead, Cardington, Logan, New Lexington, Somerset,
        Thornville, Ostrander, Ashley`),
    },
  },

  indianapolis: {
    name: "Indianapolis",
    shortName: "Indy",
    basis: "CBSA 26900 Indianapolis–Carmel–Greenwood.",
    zip3: { IN: L("462") },
    cities: {
      IN: L(`
        Indianapolis, Carmel, Fishers, Noblesville, Westfield, Zionsville, Whitestown, Greenwood,
        Lawrence, Beech Grove, Speedway, Avon, Plainfield, Brownsburg, Danville, Pittsboro,
        Franklin, Whiteland, New Whiteland, Bargersville, Trafalgar, Greenfield, McCordsville,
        Fortville, New Palestine, Mooresville, Martinsville, Lebanon, Shelbyville, Anderson,
        Pendleton, Alexandria, Cicero, Arcadia, Atlanta, Sheridan, Nashville, Greencastle,
        Cloverdale, Camby, Clayton, Coatesville`),
    },
  },

  cleveland: {
    name: "Cleveland",
    shortName: "Cleveland",
    basis: "CBSA 17410 Cleveland (Cuyahoga, Lake, Geauga, Lorain, Medina). Akron (Summit) excluded.",
    zip3: { OH: L("441") },
    cities: {
      OH: L(`
        Cleveland, Lakewood, Parma, Parma Heights, Euclid, Cleveland Heights, Shaker Heights,
        University Heights, South Euclid, Lyndhurst, Mayfield Heights, Mayfield Village,
        Highland Heights, Beachwood, Pepper Pike, Orange, Moreland Hills, Chagrin Falls,
        Hunting Valley, Gates Mills, Solon, Bedford, Bedford Heights, Maple Heights,
        Garfield Heights, Warrensville Heights, Independence, Seven Hills, Brecksville,
        Broadview Heights, North Royalton, Strongsville, Middleburg Heights, Berea, Brook Park,
        Olmsted Falls, North Olmsted, Westlake, Bay Village, Rocky River, Fairview Park, Avon,
        Avon Lake, Sheffield Lake, Lorain, Elyria, Amherst, Oberlin, Wellington, Grafton,
        North Ridgeville, Columbia Station, Medina, Brunswick, Wadsworth, Hinckley, Valley City,
        Seville, Lodi, Mentor, Mentor on the Lake, Willoughby, Willoughby Hills, Wickliffe,
        Eastlake, Willowick, Painesville, Kirtland, Madison, Perry, Chardon, Chesterland,
        Burton, Middlefield, Newbury, Novelty, Richmond Heights, Brooklyn, Brooklyn Heights,
        Cuyahoga Heights, Newburgh Heights, Bratenahl, Walton Hills, Oakwood, Glenwillow,
        Bentleyville, Highland Hills, North Randall, Woodmere, Valley View`),
    },
  },

  nashville: {
    name: "Nashville",
    shortName: "Nashville",
    basis: "CBSA 34980 Nashville–Davidson–Murfreesboro–Franklin.",
    zip3: { TN: L("372") },
    cities: {
      TN: L(`
        Nashville, Antioch, Hermitage, Madison, Old Hickory, Goodlettsville, Joelton,
        Whites Creek, Cane Ridge, Bellevue, Brentwood, Franklin, Nolensville, Thompson's Station,
        Spring Hill, College Grove, Fairview, Arrington, Murfreesboro, Smyrna, La Vergne,
        Eagleville, Christiana, Rockvale, Lascassas, Gallatin, Hendersonville, Portland,
        White House, Westmoreland, Cottontown, Lebanon, Mount Juliet, Mt Juliet, Watertown,
        Columbia, Mount Pleasant, Culleoka, Santa Fe, Springfield, Greenbrier, Cross Plains,
        Coopertown, Dickson, Burns, White Bluff, Kingston Springs, Ashland City, Pegram,
        Pleasant View, Chapmansboro, Lafayette, Carthage, Gordonsville, Hartsville, Woodbury,
        Centerville`),
    },
  },

  "virginia-beach": {
    name: "Virginia Beach–Norfolk",
    shortName: "Hampton Roads",
    basis: "CBSA 47260 Virginia Beach–Chesapeake–Norfolk (Hampton Roads, plus Currituck, Camden and Gates, NC).",
    // 233/234 left out: they include Eastern Shore (Accomack/Northampton) ZIPs.
    zip3: { VA: L("235, 236, 237") },
    cities: {
      VA: L(`
        Virginia Beach, Norfolk, Chesapeake, Newport News, Hampton, Portsmouth, Suffolk,
        Poquoson, Williamsburg, Yorktown, Seaford, Grafton, Hayes, Gloucester, Gloucester Point,
        Smithfield, Carrollton, Windsor, Zuni, Toano, Mathews`),
      NC: L("Moyock, Currituck, Shawboro, Camden, South Mills, Gatesville, Grandy, Jarvisburg, Poplar Branch, Knotts Island, Corolla"),
    },
  },

  jacksonville: {
    name: "Jacksonville",
    shortName: "Jacksonville",
    basis: "CBSA 27260 Jacksonville (Duval, St. Johns, Clay, Nassau, Baker).",
    zip3: { FL: L("322") },
    cities: {
      FL: L(`
        Jacksonville, Jacksonville Beach, Neptune Beach, Atlantic Beach, Ponte Vedra Beach,
        Ponte Vedra, Saint Augustine, St Augustine, Saint Augustine Beach, St Augustine Beach,
        Saint Johns, St Johns, Orange Park, Fleming Island, Middleburg, Green Cove Springs,
        Keystone Heights, Penney Farms, Fernandina Beach, Amelia Island, Yulee, Callahan,
        Hilliard, Bryceville, Macclenny, Glen Saint Mary, Glen St Mary, Sanderson, Baldwin,
        Elkton, Hastings`),
    },
  },

  providence: {
    name: "Providence",
    shortName: "Providence",
    basis: "CBSA 39300 Providence–Warwick (all of Rhode Island + Bristol County, MA).",
    // 028/029 are Rhode Island's only ZIP prefixes: every RI listing maps.
    zip3: { RI: L("028, 029") },
    cities: {
      RI: L(`
        Providence, Cranston, Warwick, Pawtucket, East Providence, Woonsocket, Cumberland,
        Coventry, North Providence, South Kingstown, West Warwick, Johnston, North Kingstown,
        Newport, Bristol, Westerly, Smithfield, Lincoln, Central Falls, Portsmouth, Barrington,
        Middletown, Burrillville, Narragansett, Tiverton, East Greenwich, North Smithfield,
        Scituate, Glocester, Warren, Hopkinton, Charlestown, Richmond, Exeter, West Greenwich,
        Jamestown, Little Compton, Foster, New Shoreham, Block Island, Wakefield, Kingston,
        Peace Dale, Saunderstown, Greenville, Harrisville, Pascoag, Chepachet, Riverside,
        Rumford, Ashaway, Slatersville, Manville, North Scituate`),
      MA: L(`
        Attleboro, North Attleborough, North Attleboro, Seekonk, Rehoboth, Swansea, Somerset,
        Fall River, Westport, Dartmouth, North Dartmouth, South Dartmouth, New Bedford,
        Fairhaven, Acushnet, Freetown, East Freetown, Assonet, Berkley, Dighton, North Dighton,
        Taunton, Raynham, Easton, North Easton, South Easton, Norton, Mansfield`),
    },
  },

  milwaukee: {
    name: "Milwaukee",
    shortName: "Milwaukee",
    basis: "CBSA 33340 Milwaukee–Waukesha (Milwaukee, Waukesha, Ozaukee, Washington). Kenosha is in chicago; Madison is its own CBSA.",
    zip3: { WI: L("532") },
    cities: {
      WI: L(`
        Milwaukee, Wauwatosa, West Allis, Greenfield, Franklin, Oak Creek, South Milwaukee,
        Cudahy, Saint Francis, St Francis, Greendale, Hales Corners, West Milwaukee, Shorewood,
        Whitefish Bay, Fox Point, Glendale, River Hills, Bayside, Brown Deer, Waukesha,
        Brookfield, Elm Grove, New Berlin, Muskego, Menomonee Falls, Germantown, Pewaukee,
        Hartland, Delafield, Oconomowoc, Mukwonago, Big Bend, Wales, Sussex, Lannon, Merton,
        North Prairie, Dousman, Eagle, Genesee Depot, Nashotah, Okauchee, Butler, Mequon,
        Thiensville, Cedarburg, Grafton, Port Washington, Saukville, Fredonia, Belgium,
        West Bend, Hartford, Slinger, Jackson, Kewaskum, Richfield, Hubertus, Colgate, Allenton`),
    },
  },

  raleigh: {
    name: "Raleigh",
    shortName: "Raleigh",
    basis: "CBSA 39580 Raleigh–Cary (Wake, Johnston, Franklin). Durham–Chapel Hill (CBSA 20500) excluded. Core slug quirk: city:nc_raleigh reported only 437 for sale in the core city.",
    zip3: { NC: L("276") },
    cities: {
      NC: L(`
        Raleigh, Cary, Apex, Morrisville, Holly Springs, Fuquay-Varina, Wake Forest, Garner,
        Knightdale, Wendell, Zebulon, Rolesville, Willow Spring, New Hill, Clayton, Smithfield,
        Selma, Benson, Four Oaks, Kenly, Princeton, Pine Level, Louisburg, Youngsville,
        Franklinton, Bunn`),
    },
  },

  "oklahoma-city": {
    name: "Oklahoma City",
    shortName: "OKC",
    basis: "CBSA 36420 Oklahoma City (Oklahoma, Cleveland, Canadian, Logan, McClain, Grady, Lincoln). Shawnee (Pottawatomie) excluded.",
    zip3: { OK: L("731") },
    cities: {
      OK: L(`
        Oklahoma City, Edmond, Norman, Moore, Midwest City, Del City, Yukon, Mustang, Choctaw,
        Jones, Bethany, Warr Acres, The Village, Nichols Hills, Piedmont, Guthrie, Newcastle,
        Blanchard, Tuttle, Purcell, Noble, Harrah, Spencer, Luther, Arcadia, El Reno, Chickasha,
        Goldsby, Nicoma Park, Valley Brook, Crescent, Cashion, Minco, Chandler, Union City`),
    },
  },

  memphis: {
    name: "Memphis",
    shortName: "Memphis",
    basis: "CBSA 32820 Memphis (TN: Shelby, Fayette, Tipton; MS: DeSoto, Marshall, Tate, Tunica, Benton; AR: Crittenden).",
    zip3: { TN: L("381") },
    cities: {
      TN: L(`
        Memphis, Bartlett, Germantown, Collierville, Cordova, Arlington, Lakeland, Millington,
        Atoka, Munford, Covington, Brighton, Oakland, Somerville, Rossville, Piperton, Eads,
        Gallaway, Mason, Drummonds`),
      MS: L("Southaven, Olive Branch, Horn Lake, Hernando, Walls, Nesbit, Lake Cormorant, Byhalia, Holly Springs, Senatobia, Coldwater, Tunica"),
      AR: L("West Memphis, Marion, Earle"),
    },
  },

  richmond: {
    name: "Richmond",
    shortName: "Richmond",
    basis: "CBSA 40060 Richmond, VA.",
    zip3: { VA: L("232") },
    cities: {
      VA: L(`
        Richmond, Henrico, Glen Allen, Highland Springs, Sandston, Mechanicsville, Midlothian,
        Chesterfield, Chester, North Chesterfield, Moseley, Ashland, Hanover, Montpelier,
        Beaverdam, Doswell, Rockville, Goochland, Manakin Sabot, Maidens, Crozier, Powhatan,
        New Kent, Quinton, Providence Forge, Prince George, Petersburg, Hopewell,
        Colonial Heights, Dinwiddie, Amelia Court House, Charles City, King William, Aylett,
        West Point`),
    },
  },

  louisville: {
    name: "Louisville",
    shortName: "Louisville",
    basis: "CBSA 31140 Louisville/Jefferson County (KY: Jefferson, Bullitt, Oldham, Henry, Shelby, Spencer, Trimble; IN: Clark, Floyd, Harrison, Washington, Scott).",
    zip3: { KY: L("402") },
    cities: {
      KY: L(`
        Louisville, Jeffersontown, Saint Matthews, St Matthews, Shively, Lyndon, Middletown,
        Prospect, Anchorage, Fern Creek, Fisherville, Crestwood, La Grange, Pewee Valley, Goshen,
        Shepherdsville, Mount Washington, Hillview, Lebanon Junction, Shelbyville, Simpsonville,
        Taylorsville, Bedford, Eminence, New Castle, Pleasureville`),
      IN: L(`
        Jeffersonville, Clarksville, Sellersburg, Charlestown, Borden, Henryville, New Albany,
        Floyds Knobs, Georgetown, Greenville, Lanesville, Corydon, Elizabeth, Palmyra, Salem,
        Scottsburg, Austin`),
    },
  },

  "new-orleans": {
    name: "New Orleans",
    shortName: "New Orleans",
    basis: "CBSA 35380 New Orleans–Metairie.",
    zip3: { LA: L("701") },
    cities: {
      LA: L(`
        New Orleans, Metairie, Kenner, Harvey, Marrero, Gretna, Westwego, Terrytown, Harahan,
        River Ridge, Jefferson, Avondale, Waggaman, Bridge City, Elmwood, Belle Chasse,
        Chalmette, Arabi, Meraux, Violet, Saint Bernard, St Bernard, Slidell, Mandeville,
        Covington, Abita Springs, Madisonville, Pearl River, Lacombe, Folsom, Bush, Luling,
        Destrehan, Boutte, Hahnville, Saint Rose, St Rose, Norco, LaPlace, Reserve, Garyville,
        Edgard, Lutcher, Gramercy, Vacherie, Paulina, Convent, Port Sulphur, Buras, Lafitte,
        Barataria, Grand Isle`),
    },
  },

  "salt-lake-city": {
    name: "Salt Lake City",
    shortName: "SLC",
    basis: "CBSA 41620 Salt Lake City–Murray (Salt Lake, Tooele). Ogden (Davis/Weber) and Provo (Utah County) excluded.",
    zip3: { UT: L("841") },
    cities: {
      UT: L(`
        Salt Lake City, West Valley City, West Jordan, Sandy, South Jordan, Taylorsville, Murray,
        Millcreek, Holladay, Cottonwood Heights, Midvale, Draper, Riverton, Herriman, Bluffdale,
        South Salt Lake, Kearns, Magna, Copperton, Alta, Tooele, Grantsville, Stansbury Park, Erda,
        Lake Point, Stockton, Rush Valley, Wendover`),
    },
  },

  hartford: {
    name: "Hartford",
    shortName: "Hartford",
    basis: "CBSA 25540 Hartford–West Hartford–East Hartford (Hartford, Tolland, Middlesex counties). Added as the 50th metro: the next-largest CBSA after the supply survey's list (San Jose folded into sf-bay).",
    zip3: { CT: L("061") },
    cities: {
      CT: L(`
        Hartford, West Hartford, East Hartford, Manchester, New Britain, Bristol, Glastonbury,
        Wethersfield, Newington, Rocky Hill, Cromwell, Middletown, Portland, East Hampton, Haddam,
        East Haddam, Old Saybrook, Essex, Deep River, Chester, Clinton, Westbrook, Killingworth,
        Durham, Middlefield, Simsbury, Avon, Farmington, Canton, Granby, East Granby, Suffield,
        Windsor, Windsor Locks, Bloomfield, South Windsor, Enfield, East Windsor, Ellington,
        Vernon, Rockville, Tolland, Coventry, Mansfield, Storrs, Willington, Stafford Springs,
        Somers, Hebron, Columbia, Andover, Bolton, Marlborough, Berlin, Kensington, Plainville,
        Southington, Plantsville, Burlington, Hartland, Union, Unionville, Collinsville,
        Weatogue, Broad Brook, Moodus, Higganum, Ivoryton, Centerbrook`),
    },
  },

  buffalo: {
    name: "Buffalo",
    shortName: "Buffalo",
    basis: "CBSA 15380 Buffalo–Cheektowaga (Erie, Niagara).",
    zip3: { NY: L("142") },
    cities: {
      NY: L(`
        Buffalo, Amherst, Cheektowaga, Tonawanda, North Tonawanda, Kenmore, Williamsville,
        Getzville, East Amherst, Clarence, Clarence Center, Lancaster, Depew, West Seneca,
        Orchard Park, Hamburg, Lackawanna, Blasdell, East Aurora, Elma, Alden, Akron,
        Grand Island, Lockport, Niagara Falls, Lewiston, Youngstown, Sanborn, Ransomville,
        Wilson, Newfane, Olcott, Middleport, Gasport, Barker, Eden, Angola, Derby, Lake View,
        Boston, Colden, Springville, Holland, Marilla, Bowmansville, Sloan, North Collins,
        Farnham`),
    },
  },

  honolulu: {
    name: "Honolulu",
    shortName: "Honolulu",
    basis: "CBSA 46520 Urban Honolulu (Honolulu County = Oʻahu).",
    // 968 is all Honolulu. 967 also covers the neighbour islands, so Oʻahu
    // towns outside 968 map by name ("Kailua" ≠ "Kailua-Kona").
    zip3: { HI: L("968") },
    cities: {
      HI: L(`
        Honolulu, Pearl City, Aiea, Kapolei, Ewa Beach, Waipahu, Mililani, Wahiawa, Kaneohe,
        Kailua, Waimanalo, Haleiwa, Waialua, Waianae, Kahuku, Laie, Hauula, Kaaawa, Kunia,
        Schofield Barracks`),
    },
  },

  boise: {
    name: "Boise",
    shortName: "Boise",
    basis: "CBSA 14260 Boise City (Ada, Canyon, Gem, Boise, Owyhee).",
    zip3: { ID: L("837") },
    cities: {
      ID: L(`
        Boise, Meridian, Nampa, Caldwell, Eagle, Kuna, Star, Middleton, Garden City, Emmett,
        Idaho City, Horseshoe Bend, Melba, Parma, Notus, Wilder, Greenleaf, Homedale, Marsing`),
    },
  },
};

// ── normalisation ─────────────────────────────────────────────────────────

/**
 * Lowercase, strip diacritics, drop apostrophes ("Lee's" = "Lees"), turn any
 * other punctuation into a space, collapse whitespace. Never expands
 * abbreviations: "St" and "Saint" stay distinct (list both).
 */
export function normalizeCity(city: string): string {
  return city
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’‘`ʻ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** First 5 digits of a ZIP / ZIP+4; restores a stripped leading zero. Null if not a ZIP. */
export function normalizeZip(zip: string | null | undefined): string | null {
  if (!zip) return null;
  const m = /^\s*(\d{4,5})(?:[-\s]?\d{4})?\s*$/.exec(zip);
  if (!m) return null;
  return m[1].padStart(5, "0");
}

// ── index ─────────────────────────────────────────────────────────────────

export interface MapConflict {
  kind: "city" | "zip3" | "zip5";
  key: string;
  metros: MetroId[];
}

interface MetroIndex {
  city: Map<string, MetroId>;
  zip3: Map<string, MetroId>;
  zip5: Map<string, MetroId>;
  conflicts: MapConflict[];
}

function buildIndex(): MetroIndex {
  const idx: MetroIndex = { city: new Map(), zip3: new Map(), zip5: new Map(), conflicts: [] };
  const seen = { city: new Map<string, MetroId[]>(), zip3: new Map<string, MetroId[]>(), zip5: new Map<string, MetroId[]>() };
  const add = (kind: "city" | "zip3" | "zip5", key: string, id: MetroId) => {
    const owners = seen[kind].get(key) ?? [];
    owners.push(id);
    seen[kind].set(key, owners);
    if (!idx[kind].has(key)) idx[kind].set(key, id); // first wins; conflicts are a test failure
  };
  for (const id of METRO_IDS) {
    const def = METROS[id];
    for (const [st, names] of Object.entries(def.cities)) {
      for (const n of names ?? []) add("city", `${st}|${normalizeCity(n)}`, id);
    }
    for (const [st, zips] of Object.entries(def.zip3 ?? {})) {
      for (const z of zips ?? []) add("zip3", `${st}|${z}`, id);
    }
    for (const [st, zips] of Object.entries(def.zip5 ?? {})) {
      for (const z of zips ?? []) add("zip5", `${st}|${z}`, id);
    }
  }
  for (const kind of ["city", "zip3", "zip5"] as const) {
    for (const [key, owners] of seen[kind]) {
      if (owners.length > 1) idx.conflicts.push({ kind, key, metros: owners });
    }
  }
  return idx;
}

const INDEX = buildIndex();

/** Map entries claimed more than once (same metro twice counts too). Must be empty. */
export function findMapConflicts(): MapConflict[] {
  return INDEX.conflicts.slice();
}

/** States a metro spans (from its city and ZIP rules). */
export function metroStates(id: MetroId): StateCode[] {
  const def = METROS[id];
  const s = new Set<StateCode>([
    ...(Object.keys(def.cities) as StateCode[]),
    ...(Object.keys(def.zip3 ?? {}) as StateCode[]),
    ...(Object.keys(def.zip5 ?? {}) as StateCode[]),
  ]);
  return [...s].sort();
}

export function isMetroId(value: string): value is MetroId {
  return (METRO_IDS as readonly string[]).includes(value);
}

/**
 * The metro a listing belongs to, or null. Order: zip5 → zip3 → (state, city).
 * ZIP rules only match within their own state.
 */
export function resolveMetro(l: { city: string; state: string; zipCode?: string | null }): MetroId | null {
  const state = l.state.trim().toUpperCase();
  const zip = normalizeZip(l.zipCode);
  if (zip) {
    const z5 = INDEX.zip5.get(`${state}|${zip}`);
    if (z5) return z5;
    const z3 = INDEX.zip3.get(`${state}|${zip.slice(0, 3)}`);
    if (z3) return z3;
  }
  return INDEX.city.get(`${state}|${normalizeCity(l.city)}`) ?? null;
}

/**
 * Deterministic serialisation of the membership rules (ids, cities, ZIPs;
 * sorted, so reordering alone doesn't change it). Display text (name,
 * shortName, basis) is excluded: it doesn't change which metro a listing
 * gets, so editing it needs no version bump or backfill. The fingerprint test
 * hashes this and fails unless METRO_MAP_VERSION is bumped with the hash.
 */
export function metroMapCanonical(): string {
  const sortObj = (o: Partial<Record<string, readonly string[]>> | undefined) =>
    Object.fromEntries(
      Object.entries(o ?? {})
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, [...(v ?? [])].map((x) => x.trim()).sort()]),
    );
  return JSON.stringify(
    METRO_IDS.map((id) => {
      const d = METROS[id];
      return { id, cities: sortObj(d.cities), zip3: sortObj(d.zip3), zip5: sortObj(d.zip5) };
    }),
  );
}
