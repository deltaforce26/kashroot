/**
 * The whole UI string layer. Hebrew is the source language — the design was drawn
 * in Hebrew and 3h is the same screens rendered in English, so both come from one
 * component tree with `dir` flipped rather than a forked layout.
 *
 * `Strings = typeof he` makes the English table exhaustive: a missing key is a
 * compile error, not a silent Hebrew leak into the English UI.
 */

export type Lang = "he" | "en";

export const DIR: Record<Lang, "rtl" | "ltr"> = { he: "rtl", en: "ltr" };

/* Counted nouns for the directory copy, so "1 restaurants" can never be printed. */
const restaurantsHe = (n: number): string => (n === 1 ? "מסעדה אחת" : `${n} מסעדות`);
const citiesHe = (n: number): string => (n === 1 ? "עיר אחת" : `${n} ערים`);
const restaurantsEn = (n: number): string => (n === 1 ? "1 restaurant" : `${n} restaurants`);
const citiesEn = (n: number): string => (n === 1 ? "1 city" : `${n} cities`);

const he = {
  appName: "Kashroot",
  nav: { home: "בית", search: "חיפוש", map: "מפה", saved: "שמורים", profile: "פרופיל" },

  onboarding: {
    skip: "דילוג",
    presetTitle: "איך אתם אוכלים?",
    presetLead:
      "מגדירים פעם אחת — ומעכשיו כל מסעדה נבדקת לפי הסטנדרט שלכם. אפשר לדייק בהמשך.",
    continue: "המשך",
    neutralityNote: "האפליקציה לא פוסקת הלכה — אתם בוחרים, אנחנו מציגים עובדות ומקורות.",
    certifiersTitle: "אילו גופי כשרות?",
    certifiersLead: "סמנו את הגופים שאתם מקבלים. הרשימה מוצגת בסדר אלפביתי בלבד.",
    extraRequirements: "דרישות נוספות",
    extraRequirementsLead: "כל דרישה חייבת להופיע במפורש בתעודה כדי להיחשב כמתקיימת.",
    finish: "סיום — הצגת התאמות",
    noneSelected: "לא נבחר אף גוף כשרות — בלי רשימה אין מה לבדוק מולו.",
    selectedCount: (n: number) => `${n} נבחרו`,
  },

  // Preset copy names the set each one selects. It never says one certifier is
  // stricter, better or higher than another — the app does not rule on halacha, and
  // a preset is a shortcut for filling your own list, not a recommendation.
  presets: {
    // `rabbanut` ("רבנות מקומית") was withdrawn with its preset — see the note on
    // PRESET_ORDER in profile/profile.ts. Restore the copy when the preset returns.
    any: { title: "כל תעודת כשרות", subtitle: "כל מסעדה עם תעודה בתוקף" },
    mehadrin: { title: "רבנות מהדרין + בד״צים", subtitle: "רבנות ברמת מהדרין, וכל הבד״צים ברשימה" },
    badatz: { title: "מותאם אישית", subtitle: "בוחרים בדיוק אילו גופי כשרות" },
    custom: { title: "מותאם אישית", subtitle: "בחירה מהרשימה המלאה" },
  },

  home: {
    nearYou: "מחפשים ליד",
    changeLocation: "שינוי מיקום החיפוש",
    openFilters: "סינון תוצאות",
    filtersActive: "סינון פעיל",
    resultsTitle: (n: number) => `${n} מסעדות נבדקו עבורך`,
    resultsSub: "לפי הפרופיל שלך · במרחק הליכה ונסיעה קצרה",
  },

  // The filter bar and its sheet (components/filters/). A chip shows its label at
  // the default and its value once picked, so every value has to read on its own in
  // a pill. `rating` scores a restaurant as a place to eat — never a certifier, never
  // kashrut — and is the one key the neutrality guard exempts, by path.
  filters: {
    title: "סינון",
    kashrut: "כשרות",
    openNow: "פתוח עכשיו",
    radius: "רדיוס",
    diet: "סוג אוכל",
    rating: "דירוג",
    radiusValue: (km: number) => `${km} ק״מ`,
    // Isolated left-to-right: in a Hebrew line a bare "4+" is laid out as "+4".
    ratingValue: (min: number) => `⁦${min}+⁩`,
    summary: (label: string, n: number) => `${label} · ${n}`,
    certifiersUnavailable: "רשימת גופי הכשרות עדיין לא נטענה.",
    clear: "נקה",
    clearAll: "נקה הכל",
    apply: "החל",
    // Named separately from `apply` — the same accessible name on two buttons gives
    // a screen-reader user no way to tell them apart.
    close: "סגירת הסינון",
  },

  search: {
    searchingNear: "מחפשים ליד",
    placeholder: "חיפוש מקום, עיר או מסעדה…",
    // With the device as the origin the field says what it is now searching around.
    nearPlaceholder: (name: string) => `מסעדות ליד ${name}…`,
    // The search bar's dropdown (components/SearchBar.tsx). Cities scope the whole
    // search, places are points to measure from, and the first row searches by name.
    cities: "ערים",
    places: "כתובות ומקומות",
    searchNames: (q: string) => `חיפוש מסעדות בשם "${q}"`,
    cityCount: (n: number) => `${n} מקומות`,
    suggestionsLabel: "הצעות חיפוש",
    resultCount: (n: number) => `${n} תוצאות`,
  },

  verdict: {
    match: "מתאים לך",
    matchLong: "מתאים לפרופיל שלך",
    noMatch: "לא מתאים לך",
    noMatchLong: "לא מתאים לפרופיל שלך",
    unknown: "לא מאומת",
    unknownLong: "אין לנו מספיק ראיות",
    whyMatch: "למה זה מתאים לך",
    whyNoMatch: "למה זה לא מתאים לך",
    whyUnknown: "מה חסר לנו כאן",
    unknownHelp:
      "״לא מאומת״ זה לא ״לא כשר״. זה אומר שאין בידינו ראיה מאומתת שעונה על הפרופיל שלכם — ואנחנו לא מנחשים.",
    noMatchHelp: "לפי מה שפורסם, התעודה כאן לא עונה על מה שהגדרתם. העובדות למטה.",
    // A closing paragraph written per cause. UNKNOWN is a primary path through this
    // product, not an edge case, so "we don't know" gets a real explanation of what
    // is missing and what would change the answer — never a shrug.
    followUp: {
      evidence_stale:
        "האימות האחרון שלנו כאן ישן מכדי להסתמך עליו. ייתכן מאוד שהתעודה תקפה לחלוטין — פשוט לא בדקנו לאחרונה, ולא ננחש. נציג תשובה ברורה ברגע שנאמת מחדש.",
      no_freshness_evidence:
        "מעולם לא אימתנו את הרשומה הזו בעצמנו, ולכן אין לנו על מה להסתמך. זה חוסר אצלנו, לא ממצא על העסק.",
      certificate_expired:
        "התוקף פג ולא הגיעה אלינו ראיה לחידוש. עסקים רבים מחדשים בזמן — אנחנו פשוט עוד לא ראינו את התעודה החדשה.",
      certificate_not_yet_valid: "התעודה שבידינו עוד לא נכנסה לתוקף, ולכן אינה משמשת כראיה.",
      certificate_pending: "התעודה אצלנו ממתינה לאימות. עד שיושלם, אנחנו לא מסתמכים עליה.",
      attribute_unknown:
        "התעודה פשוט לא מציינת את מה שביקשתם. ייתכן שזה מתקיים בפועל — אבל לא נניח את זה עבורכם.",
      level_unknown:
        "רמת התעודה לא פורסמה, ולכן אי אפשר לאשר את המינימום שהגדרתם לגוף הזה.",
      no_certificate:
        "אין אצלנו תעודה עבור העסק הזה. זה לא אומר שאין לו — רק שלא אימתנו אחת.",
      certificate_state_unrecognized:
        "מצב התעודה לא מזוהה אצלנו, ולכן איננו מסתמכים עליה. זו זהירות מצדנו.",
      certifier_not_in_whitelist:
        "גוף הכשרות הזה פשוט לא ברשימה שלכם. אפשר להוסיף אותו בפרופיל בכל רגע — והתשובה כאן תשתנה מיד.",
      attribute_false:
        "הדרישה הזו פורסמה במפורש כלא מתקיימת. זו עובדה שמופיעה בתעודה, לא הערכה שלנו.",
      level_below_minimum:
        "הרמה שפורסמה על התעודה נמוכה מהמינימום שהגדרתם לגוף הזה. אפשר לשנות את המינימום בפרופיל.",
      certificate_revoked:
        "גוף הכשרות ביטל את התעודה. זו עובדה שהוא פרסם — לא מסקנה שלנו.",
    },
  },

  fit: {
    label: "התאמת העדפות",
    aria: (score: number) => `ציון התאמת העדפות ${score} מתוך 100 — מרחק, שעות ונוחות בלבד`,
    explain: "מרחק, פתוח עכשיו, טווח מחירים ונוחות. לא קשור לכשרות.",
    components: {
      distance: "מרחק",
      open_now: "פתוח עכשיו",
      price: "טווח מחירים",
      amenities: "נוחות",
      diet: "סוג מטבח",
    },
  },

  restaurant: {
    certificate: "תעודת הכשר",
    validUntil: (date: string) => `בתוקף עד ${date}`,
    noExpiry: "לא פורסם תאריך תפוגה",
    verifiedBy: (who: string) => `אומת ע״י ${who}`,
    neverVerified: "לא אומת מעולם על ידינו",
    source: "מקור",
    sources: {
      certifier_portal: "פורטל גוף הכשרות",
      official_list: "רשימה רשמית שפורסמה",
      moderator_verified: "אימות מנהל תוכן",
      owner_submitted: "נמסר ע״י בעל העסק",
      field_verification: "בדיקה בשטח",
      restaurant_claim: "פרסום של המסעדה עצמה",
    },
    otherCertificates: "תעודות נוספות ברשומה",
    navigateWaze: "ניווט ב־Waze",
    navigateGoogle: "Google Maps",
    call: "התקשרות",
    share: "שיתוף",
    linkCopied: "הקישור הועתק",
    save: "שמירה",
    saved: "נשמר",
    report: {
      open: "משהו לא מדויק? דיווח על עסק ›",
      button: "דיווח",
      title: "דיווח על העסק",
      lead: "מה לא מדויק?",
      messageLabel: "פרטים נוספים (לא חובה)",
      messagePlaceholder: "מה ראיתם במקום?",
      submit: "שליחת דיווח",
      sending: "שולח…",
      sent: "תודה, נבדוק את זה.",
      sentLead: "הדיווח עובר לבדיקה ידנית. הוא לא משנה את הסטטוס בעצמו.",
      error: "הדיווח לא נשלח. נסו שוב.",
      rateLimited: "יותר מדי ניסיונות. נסו שוב מאוחר יותר.",
      close: "סגירה",
      types: {
        closed: "העסק נסגר",
        no_certificate_displayed: "אין תעודה תלויה",
        different_certifier: "תעודה של גוף אחר",
        expired_certificate: "התעודה פגה",
        wrong_details: "פרטים שגויים",
        wrong_hours: "שעות שגויות",
        other: "אחר",
      },
    },
    photo: {
      upload: "העלאת צילום תעודה",
      uploadHint: "עזרו לאחרים: צלמו את תעודת הכשרות שתלויה על הקיר",
      sheetTitle: "הוספת צילום תעודה",
      sheetLead: "כל צילום נבדק ידנית לפני שהוא מופיע, והוא לא משנה סטטוס בעצמו.",
      takePhoto: "צילום במצלמה",
      takePhotoHint: "פותח את המצלמה האחורית",
      chooseFile: "בחירה מהגלריה",
      chooseFileHint: "JPEG, PNG או WebP · עד 15MB",
      cancel: "ביטול",
      previewTitle: "לשלוח את הצילום?",
      previewAlt: "תצוגה מקדימה של הצילום",
      previewLead: "ודאו שרואים בבירור את שם הגוף המכשיר, שם העסק ותאריך התוקף.",
      send: "שליחה לבדיקה",
      retake: "צילום מחדש",
      chooseAnother: "בחירת תמונה אחרת",
      tryAgain: "ניסיון נוסף",
      sentLead: "תודה! הצילום יעבור לבדיקה. הסטטוס לא משתנה עד שהוא מאושר.",
      done: "סיום",
      pending: "ממתין לאישור",
      uploading: "מעלה…",
      sent: "נשלח — ממתין לאישור",
      view: "הצגת צילום התעודה בגודל מלא",
      alt: "צילום תעודת הכשר",
      close: "סגירה",
      errors: {
        tooLarge: "הקובץ גדול מדי (עד 15MB).",
        badType: "אפשר להעלות רק תמונה: JPEG, PNG או WebP.",
        exists: "לתעודה הזו כבר יש צילום מאושר.",
        pending: "צילום של התעודה כבר ממתין לאישור.",
        network: "אין חיבור. נסו שוב.",
        generic: "ההעלאה נכשלה. נסו שוב.",
        rateLimited: "יותר מדי ניסיונות. נסו שוב מאוחר יותר.",
      },
    },
    hours: {
      title: "שעות פתיחה",
      openNow: "פתוח עכשיו",
      closedNow: "סגור עכשיו",
      closedDay: "סגור",
      open24: "פתוח 24 שעות",
      openUntil: (time: string) => `פתוח עד ${time}`,
      opensAt: (time: string) => `נפתח ב-${time}`,
    },
    gallery: {
      title: "גלריה",
      count: (n: number) => (n === 1 ? "תמונה אחת" : `${n} תמונות`),
      caption: "תמונות מגוגל",
    },
    details: {
      title: "פרטים",
      address: "כתובת",
      phone: "טלפון",
      website: "אתר",
    },
    navigate: "ניווט",
    googleAttribution: "תמונות ושעות הפתיחה: Google",
    noCertificate: "לא קיימת אצלנו תעודה עבור העסק הזה.",
  },

  saved: {
    title: "שמורים",
    // The list the heart on a card drops a place into. Named lists are built on the
    // saved screen; this one exists so a single tap never has to ask a question.
    defaultList: "שמורים",
    footer:
      "רשימות נשמרות למכשיר וזמינות ללא קליטה.\nשיתוף רשימה יוצר קישור לצפייה בלבד.",
    offline: "זמין אופליין",
    placesCount: (n: number) => (n === 1 ? "מקום אחד" : `${n} מקומות`),
    matchCount: (n: number) => `${n} מתאימים`,
    unknownCount: (n: number) => `${n} לא מאומת`,
    noMatchCount: (n: number) => `${n} לא מתאימים`,
    listPhoto: "תמונת רשימה",
    newList: "רשימה חדשה",
    openList: (name: string) => `פתיחת הרשימה ״${name}״`,
    back: "חזרה לשמורים",
    share: "שיתוף הרשימה",
    listCopied: "הרשימה הועתקה",
    // The text that leaves the app when a list is shared. It names places and links
    // only — never a verdict, because the recipient's own profile decides that.
    shareHeading: (name: string, n: number) =>
      n === 1
        ? `${name} — מקום ששמרתי ב־Kashroot:`
        : `${name} — ${n} מקומות ששמרתי ב־Kashroot:`,
    shareNote: "פותחים קישור ורואים את מצב הכשרות לפי הפרופיל שלכם — לא לפי שלי.",
    degradeTitle: (list: string) => `עדכון כשרות ברשימה ״${list}״`,
    degradeBody: (name: string, why: string, verdict: string) =>
      `״${name}״ — ${why}. הסטטוס ירד ל״${verdict}״ עד לעדכון ראיה חדשה.`,
    empty: {
      title: "עוד אין רשימות שמורות",
      body: "פותחים רשימה חדשה, או שומרים מקום בלחיצה על הלב — הכול נשמר במכשיר וזמין גם ללא קליטה.",
    },
    listEmpty: {
      title: "הרשימה עוד ריקה",
      body: "כל מקום שתשמרו לרשימה הזאת יופיע כאן.",
    },
    notFound: {
      title: "הרשימה הזאת לא קיימת",
      body: "אולי היא נמחקה מהמכשיר. הרשימות שלכם נמצאות במסך השמורים.",
    },
    removeFromList: "הסרה מהרשימה",
    deleteList: "מחיקת הרשימה",
    deleteListConfirm: "למחוק את הרשימה? המקומות עצמם לא נמחקים מהמאגר.",
    delete: "מחיקה",
    cancel: "ביטול",
    // The search-and-tick shared by every sheet that puts places into a list.
    picker: {
      searchPlaceholder: "חיפוש מקום להוספה",
      noResults: "לא נמצא מקום בשם הזה.",
    },
    // The new-list sheet.
    create: {
      title: "רשימה חדשה",
      close: "סגירת החלון",
      nameLabel: "שם הרשימה",
      namePlaceholder: "למשל: ארוחות עם ההורים",
      nameTaken: "כבר קיימת רשימה בשם הזה.",
      addPlaces: "הוספת מקומות",
      addPlacesLead: "אפשר לבחור כמה מקומות עכשיו, ואפשר להוסיף בהמשך.",
      selected: (n: number) => (n === 1 ? "מקום אחד נבחר" : `${n} מקומות נבחרו`),
      submit: "יצירת הרשימה",
    },
    // Adding to a list that already exists. Every tap here commits immediately.
    add: {
      title: (list: string) => `הוספת מקומות ל״${list}״`,
      action: "הוספת מקומות",
      lead: "כל סימון נשמר מיד. סימון חוזר מוציא את המקום מהרשימה.",
      done: "סיום",
    },
    // The sheet the heart opens once there is more than one list.
    saveTo: {
      title: "שמירה לרשימה",
      close: "סגירת החלון",
      createWith: "יצירה ושמירה",
    },
  },

  profile: {
    title: "הפרופיל הכשרותי שלך",
    lead: "מגדירים פעם אחת — וכל מסעדה נבדקת מולו.",
    certifiers: "גופי כשרות שאתם מקבלים",
    required: "נדרש על התעודה",
    edit: "עריכה",
    none: "לא נבחר",
    language: "שפה",
    notifications: "התראות",
    notificationsValue: "מקומות שמורים בלבד",
    darkMode: "מצב כהה",
    darkModeSub: "נוח יותר לעיניים בערב",
    neutrality: "האפליקציה לא פוסקת הלכה — אתם בוחרים, אנחנו מציגים ראיות.",
    resetProfile: "איפוס הפרופיל",
  },

  map: {
    map: "מפה",
    placeholder: (place: string) => `מפה — ${place}`,
    note: "מוצגים רק עסקים שיש להם מיקום ממופה במאגר.",
    // The map has a real design for having no map — see useGoogleMaps.
    unavailableTitle: "המפה לא זמינה כרגע",
    unavailableNoKey: "לא הוגדר מפתח מפות לאפליקציה הזו. הרשימה עובדת כרגיל.",
    unavailableError: "לא הצלחנו לטעון את המפה - ייתכן שאין חיבור לרשת. הרשימה עובדת כרגיל.",
    toList: "מעבר לרשימה",
    youAreHere: "המיקום שלך",
    pinsShown: (n: number) => `${n} מקומות על המפה`,
    closeCard: "סגירת הכרטיס",
  },

  origin: {
    fromDevice: "מהמיקום שלך",
    useMyLocation: "השתמשו במיקום שלי",
    // The search bar's own button: short, because it shares a line with the field.
    nearMe: "קרוב אליי",
    // The pre-permission dialog (LocationPermissionDialog): context first, then the
    // browser's own prompt. The denied face is honest that the browser will not ask
    // again, and lists the steps for where the user actually is. Neutral, never a ruling.
    permission: {
      title: "כדי למצוא מקומות כשרים קרובים, צריך גישה למיקום",
      reason: "כך נציג קודם את המקומות הקרובים אליך.",
      allow: "אפשר מיקום",
      typeInstead: "הקלדת עיר או כתובת",
      deniedTitle: "הגישה למיקום כבויה",
      deniedLead: "הדפדפן לא יבקש שוב בעצמו. כדי להפעיל אותה:",
      retry: "נסו שוב",
      steps: {
        browser: [
          "הקישו על סמל המנעול בשורת הכתובת",
          "בחרו ״מיקום״",
          "סמנו ״אפשר״ וחזרו לכאן",
        ],
        iosBrowser: [
          "הקישו על ״aA״ בשורת הכתובת",
          "בחרו ״הגדרות אתר״",
          "תחת ״מיקום״ בחרו ״אפשר״",
        ],
        androidApp: [
          "פתחו את ״הגדרות״ במכשיר",
          "בחרו ״אפליקציות״ ואז Kashroot",
          "בחרו ״הרשאות״ ואז ״מיקום״",
          "סמנו ״אפשר רק בזמן השימוש באפליקציה״",
        ],
        iosApp: [
          "פתחו את ״הגדרות״ באייפון",
          "בחרו ״פרטיות ואבטחה״ ואז ״שירותי מיקום״",
          "בחרו ״אתרי Safari״",
          "סמנו ״בזמן השימוש ביישום״",
        ],
      },
    },
    // A brief, self-dismissing line under the bar for the transient failures only.
    notice: {
      timeout: "לא הצלחנו לאתר אותך. נסו שוב.",
      unavailable: "המיקום לא זמין כרגע.",
      unsupported: "הדפדפן הזה לא תומך במיקום.",
    },
    // The bar's button while the device is being asked, and — pressed again — the way out.
    locating: "מאתר…",
    // The bar's button once the device is the origin: the reach, and an X to drop it.
    withinKm: (n: number) => `עד ${n} ק״מ`,
    // No pin and no device position: every place in the database, paginated. The
    // header names the scope; the second line explains it where there is room.
    everywhere: "כל המקומות",
    searchingEverywhere: "מציגים את כל המקומות במאגר",
    // The header's small line when a whole city is the scope; the city is the place line.
    searchingInCity: "מחפשים בעיר",
    privacy: "המיקום נשלח רק לשרת שלנו, לא נשמר במכשיר ולא משותף.",
    title: "מאיפה לחפש?",
    close: "סגירה",
    addressLabel: "כתובת",
    addressPlaceholder: "רחוב, שכונה או עיר…",
    addressSubmit: "חיפוש הכתובת",
    searching: "מחפשים כתובת…",
    results: "כתובות שנמצאו",
    suggestions: "הצעות לכתובת",
    noResults: "לא מצאנו כתובת כזו. נסו לנסח אחרת.",
    lookupFailed: "לא הצלחנו לחפש את הכתובת. בדקו את החיבור ונסו שוב.",
  },

  // Shown on the launch screen only once the wait is long enough to need words —
  // the mark alone carries the first 1.6s. Copy is the design's, verbatim.
  launch: {
    loading: "טוען את הרשימה שלך…",
  },

  states: {
    loading: "בודקים מול הפרופיל שלך…",
    wakingUp: "עדיין טוענים — זה לוקח יותר זמן מהרגיל.",
    loadingShort: "טוען…",
    errorTitle: "לא הצלחנו להביא תשובה",
    errorNetwork: "אין חיבור לשרת. בדקו את החיבור ונסו שוב.",
    errorGeneric: "משהו השתבש בצד שלנו.",
    retry: "ניסיון חוזר",
    offlineTitle: "אתם במצב לא מקוון",
    offlineBody: "מוצג מידע שנשמר במכשיר. ייתכן שהסטטוס השתנה מאז.",
    emptyTitle: "אין כאן מקומות שתואמים את הפרופיל",
    emptyBody:
      "לא מצאנו באזור הזה עסק עם ראיה מאומתת שעונה על מה שהגדרתם. זו התשובה הכנה — לא תקלה.",
    emptyActionWiden: "הרחבת הרשימה בפרופיל",
    emptyActionAll: "הצגת כל המקומות באזור, כולל לא מאומתים",
    // Only ~56% of the corpus has coordinates, so a distance search cannot see the
    // rest. The count above a list must never read as "this is everything here".
    coverageNoteNearby:
      "לא לכל עסק במאגר יש עדיין מיקום ממופה. עסקים בלי מיקום אינם מופיעים בחיפוש לפי מרחק, כך שהרשימה הזו חלקית.",
    coverageNoteEverywhere:
      "המאגר שלנו עדיין לא מכסה את כל העסקים. מה שמוצג כאן הוא מה שאימתנו — לא כל מה שקיים.",
    loadMore: "הצגת עוד",
    // The API matches an exact case-insensitive substring — no fuzzy matching and no
    // Hebrew normalization. The corpus really does contain both פתח תקווה and פתח
    // תקוה, so a miss usually means a spelling difference, not a missing business.
    // Say that, rather than asserting the place does not exist.
    emptyQueryTitle: (query: string) => `לא מצאנו תוצאה ל״${query}״`,
    emptyQueryBody:
      "החיפוש מחפש את הטקסט בדיוק כפי שהוקלד, בשם או בכתובת. כתיב שונה לא יימצא — למשל ״תקוה״ מול ״תקווה״. נסו חלק מהשם, או איות אחר.",
    emptyQueryAction: "ניקוי החיפוש",
    // The search came back with no rows at all — before any profile or filter was
    // applied. Around a pinned origin that is a hole in our coverage; with no origin
    // it is an empty database. Named as our gap, not theirs, either way.
    nothingHereTitle: (place: string | null): string =>
      place === null ? "אין עדיין מקומות במאגר" : `אין לנו עדיין מקומות ליד ${place}`,
    nothingHereBody: (place: string | null): string =>
      place === null
        ? "המאגר שלנו עדיין ריק. זה חסר בנתונים שלנו — לא אמירה על שום מקום."
        : "המאגר עדיין לא מכסה כל אזור, ובטווח שנבחר סביב המיקום הזה אין לנו אף עסק. זה חסר בנתונים שלנו — לא אמירה על המקום. אפשר להגדיל את הטווח או לשנות מיקום.",
    nothingHereAction: "שינוי מיקום החיפוש",
    noVerifiedTitle: "אין כאן מקום שעומד בפרופיל שלך על סמך ראיה מאומתת",
    noVerifiedBody:
      "המקומות מוצגים כמו שהם, עם מה שידוע לנו על כל אחד. ״לא מאומת״ אינו ״לא כשר״ — פשוט אין בידינו ראיה שעונה על מה שהגדרתם.",
    notFound: "העסק הזה לא נמצא במאגר.",
    back: "חזרה",
  },

  // Two page-level states, distinct from the in-screen ones above. Everything in
  // `states` is a caveat drawn inside a working screen; these two replace the screen
  // entirely — an address that leads nowhere, and a screen that crashed rendering.
  notFoundPage: {
    title: "אין כאן מסך כזה",
    body: "הכתובת שהגעתם אליה לא קיימת באפליקציה. ייתכן שהקישור ישן, או שנפלה בו טעות הקלדה.",
    path: (path: string) => `הכתובת שביקשתם: ${path}`,
    home: "מעבר למסך הבית",
    back: "חזרה למסך הקודם",
  },

  // No server text reaches this page either — the crash goes to the console, the
  // user gets the sentence we wrote, plus the one fact that matters to them: the
  // profile and the saved lists live in localStorage and survive the crash.
  errorPage: {
    title: "המסך הזה נפל",
    body: "התקלה אצלנו. שום דבר שהגדרתם לא אבד - הפרופיל והרשימות השמורות נשמרים במכשיר.",
    retry: "טעינה מחדש של המסך",
    home: "מעבר למסך הבית",
    devDetails: "פרטים טכניים (בנייה מקומית בלבד)",
  },

  // The optional Google account (src/account/). It does one thing, sync, and the copy
  // promises nothing else: no alerts, no shared lists. Hebrew speaks in the plural.
  account: {
    signIn: "התחברות",
    openProfile: "מעבר לפרופיל שלך",
    openProfileOf: (name: string) => `הפרופיל של ${name}`,
    close: "סגירה",
    cancel: "ביטול",
    notNow: "לא עכשיו",
    retry: "ניסיון חוזר",
    failed: "זה לא עבר. בדקו את החיבור ונסו שוב.",
    landingPrompt: "כבר יש לכם חשבון?",
    signedInAs: (name: string) => `מחוברים כ־${name}`,
    signInSheet: {
      title: "התחברות ל־Kashroot",
      lead: "לא חובה — הכול עובד גם בלי חשבון. החשבון נועד לסנכרון:",
      benefits: [
        "אותו פרופיל כשרות ואותן רשימות בכל מכשיר",
        "החלפתם טלפון? הכול מחכה לכם בחשבון",
        "שום דבר לא מסתנכרן לפני שתאשרו",
      ],
      loading: "טוענים את הכניסה של Google…",
      signingIn: "מתחברים…",
      unavailable: "ההתחברות לא זמינה כרגע. אפשר להמשיך להשתמש באפליקציה כרגיל.",
      rejected: "Google לא אישרה את ההתחברות. נסו שוב.",
      rateLimited: "יותר מדי ניסיונות. נסו שוב מאוחר יותר.",
      network: "אין חיבור לשרת. בדקו את החיבור ונסו שוב.",
    },
    consent: {
      title: "לסנכרן עם החשבון?",
      body: "אם תאשרו, פרופיל הכשרות והרשימות השמורות שלכם יישמרו בחשבון שלכם אצלנו, ויופיעו בכל מכשיר שתתחברו בו.",
      detail:
        "פרופיל כשרות הוא מידע אישי, ולכן עד שתאשרו הוא נשאר רק במכשיר. אפשר לכבות את הסנכרון בכל רגע, ואז העותק שבחשבון נמחק.",
      accept: "סנכרון",
    },
    conflict: {
      title: "באיזה פרופיל להשתמש?",
      lead: "פרופיל הכשרות במכשיר הזה שונה מזה שבחשבון. הפרופיל שתבחרו יחליף את השני, והתשובות על כל מסעדה ייקבעו לפיו.",
      device: "במכשיר הזה",
      account: "בחשבון",
      count: (n: number) => (n === 1 ? "גוף כשרות אחד" : `${n} גופי כשרות`),
      legend: "מודגש: מה שמופיע רק באחד מהם",
      onlyHere: "רק כאן",
      withLevel: (name: string, level: string) => `${name} · ${level}`,
      useDevice: "להשתמש בפרופיל מהמכשיר",
      useAccount: "להשתמש בפרופיל מהחשבון",
      accountUnusable: "בפרופיל הזה יש גוף כשרות שכבר לא נמצא במאגר, ולכן אי אפשר להשתמש בו.",
      later: "להחליט אחר כך",
    },
    foreign: {
      title: "הנתונים כאן שייכים לחשבון אחר",
      body: "הפרופיל והרשימות שבמכשיר הזה שייכים לחשבון אחר, ולכן לא נוסיף אותם לחשבון שלכם בלי לשאול. אם הם שלכם, אפשר להוסיף אותם. אם לא, אפשר להסיר אותם מהמכשיר ולהשתמש כאן בחשבון שלכם.",
      warning: "בהסרה יאבד כל מה שלא נשמר בחשבון האחר.",
      add: "הוספת הנתונים לחשבון שלי",
      replace: "הסרה ומעבר לחשבון שלי",
    },
    card: {
      label: "החשבון שלך",
      signedOutTitle: "הפרופיל והרשימות בכל מכשיר",
      signedOutBody: "מתחברים עם Google כדי לסנכרן. לא חובה — הכול עובד גם בלי.",
      checking: "בודקים את החשבון…",
      sync: "סנכרון",
      syncOffStatus: "כבוי — הנתונים רק במכשיר הזה",
      status: {
        idle: "ממתין לסנכרון",
        syncing: "מסנכרן…",
        synced: "הכול מסונכרן",
        pending: "יש שינויים שמחכים לסנכרון",
        error: "הסנכרון לא הצליח. הנתונים שמורים במכשיר.",
      },
      tooManyLists: (count: number, max: number) =>
        `הרשימות לא מסתנכרנות: יש לכם ${count}, ואפשר לסנכרן עד ${max}. מחקו כמה רשימות והסנכרון יימשך מעצמו. הכול שמור במכשיר.`,
      tooManyPlaces: (list: string, count: number, max: number) =>
        `הרשימות לא מסתנכרנות: ב״${list}״ יש ${count} מקומות, ואפשר לסנכרן עד ${max} ברשימה. הסירו ממנה כמה מקומות והסנכרון יימשך מעצמו. הכול שמור במכשיר.`,
      conflict: "הפרופיל כאן שונה מזה שבחשבון",
      choose: "בחירה",
      foreign: "במכשיר הזה נתונים של חשבון אחר, ולכן אין כאן סנכרון",
      signOut: "התנתקות",
      delete: "מחיקת החשבון",
    },
    syncOff: {
      title: "לכבות את הסנכרון?",
      body: "העותק של הפרופיל והרשימות שבחשבון יימחק. מה ששמור במכשיר הזה יישאר.",
      confirm: "כיבוי ומחיקת העותק",
    },
    signOutSheet: {
      title: "התנתקות מהחשבון",
      body: "מה לעשות עם הפרופיל והרשימות שבמכשיר הזה?",
      flushing: "שולחים את השינויים האחרונים לחשבון…",
      unsaved: "חלק מהשינויים לא הגיעו לחשבון. אם תסירו את הנתונים מהמכשיר, הם יאבדו.",
      deviceOnly: "הסנכרון כבוי, ולכן הנתונים שמורים רק כאן. אם תסירו אותם, הם יאבדו.",
      keep: "להתנתק ולהשאיר במכשיר",
      remove: "להתנתק ולהסיר מהמכשיר",
    },
    deleteSheet: {
      title: "למחוק את החשבון?",
      body: "החשבון וכל מה ששמור בו יימחקו לצמיתות. הפרופיל והרשימות שבמכשיר הזה יישארו.",
      confirm: "מחיקת החשבון",
    },
    nudge: {
      label: "שמירה על הרשימות",
      title: "נשמר במכשיר הזה",
      body: "רוצים שהרשימות לא ילכו לאיבוד? אפשר להתחבר ולסנכרן אותן.",
    },
  },

  install: {
    title: "להתקין את Kashroot?",
    body: "מוסיפים למסך הבית ומקבלים גישה מהירה, גם ללא קליטה.",
    action: "התקנה",
    dismiss: "לא עכשיו",
  },

  attributes: {
    glatt: "גלאט",
    chalav_yisrael: "חלב ישראל",
    pas_yisrael: "פת ישראל",
    bishul_yisrael: "בישול ישראל",
    yashan: "ישן",
    kitniyot_pesach: "קטניות בפסח",
    sheruya: "שרויה",
  },

  levels: { unknown: "רמה לא פורסמה", regular: "רגיל", mehadrin: "מהדרין" },

  diet: {
    meat: "בשרי",
    dairy: "חלבי",
    pareve: "פרווה",
    fish: "דגים",
    mixed: "מעורב",
    dairy_pareve: "חלבי/פרווה",
  },

  // What search engines and share cards read (src/seo/). Facts only: a description
  // names the place, the city and the certifiers on record, never whether it
  // matches anyone — a crawler has no profile to match against.
  seo: {
    brandTitle: "Kashroot — כשרות לפי הסטנדרט שלך",
    siteDescription:
      "מסעדות כשרות שנבדקות מול הסטנדרט שלכם: מגדירים פעם אחת אילו גופי כשרות אתם מקבלים ומה חייב להופיע בתעודה — וכל מסעדה מוצגת עם התשובה והראיות מאחוריה.",
    onboardingTitle: "הגדרת פרופיל כשרות",
    restaurantDescription: (name: string, city: string | null, certifiers: string | null) =>
      [name, city, certifiers ? `כשרות: ${certifiers}` : "לא רשומה אצלנו תעודת כשרות"]
        .filter(Boolean)
        .join(" · ") + " · עובדות התעודה כפי שפורסמו, ובדיקה מול פרופיל הכשרות שלכם ב־Kashroot.",
    // The directory pages (views/CityDirectory.tsx, views/CertifierDirectory.tsx):
    // a count of what is on record and nothing about what it is worth.
    // A certifier is named as what the records list beside a restaurant — never as
    // a present-tense claim that the restaurant holds its certificate today.
    cityDescription: (city: string, n: number) =>
      `${restaurantsHe(n)} ב${city} עם תעודת כשרות רשומה במאגר, לפי גוף הכשרות — עובדות התעודה כפי שפורסמו, ב־Kashroot.`,
    cityCertifierDescription: (city: string, certifier: string, n: number) =>
      `${restaurantsHe(n)} ב${city} שבמאגר רשום לצידן ${certifier} כגוף הכשרות — שם, כתובת ועובדות התעודה כפי שפורסמו, ב־Kashroot.`,
    certifierDescription: (certifier: string, n: number, cities: number) =>
      `${restaurantsHe(n)} ב${citiesHe(cities)} שבמאגר רשום לצידן ${certifier} כגוף הכשרות — שם, כתובת ועיר כפי שנרשמו, ב־Kashroot.`,
  },

  // The profile-free restaurant page (views/RestaurantPublic.tsx): the facts on
  // record and an invitation to set a profile. It states what the certificate says
  // and is careful never to say what that means for the reader.
  publicRestaurant: {
    ctaTitle: "מתאים לסטנדרט שלכם?",
    ctaBody:
      "הגדירו פעם אחת את פרופיל הכשרות שלכם — אילו גופי כשרות אתם מקבלים ומה חייב להופיע בתעודה — ותראו כאן אם המקום הזה עונה עליו, עם הראיות.",
    cta: "הגדרת פרופיל כשרות ובדיקת המקום הזה",
    factsLead:
      "עובדות התעודה כפי שפורסמו — לא פסק הלכה. אם זה מתאים לכם תלוי בפרופיל שלכם.",
    status: "מצב התעודה",
    states: { active: "בתוקף", expired: "פג תוקף", revoked: "בוטלה", pending: "ממתינה לאימות" },
    listed: "מצוין בתעודה",
    yes: "כן",
    no: "לא",
    nothingListed: "התעודה לא מפרטת דרישות מיוחדות.",
    website: "אתר",
    updatedAt: (date: string) => `הרשומה עודכנה ${date}`,
  },

  // The front door for a visitor with no profile (views/Landing.tsx) — and for every
  // crawler. It says what the app does and lists what is in the records, city by
  // city. It names no verdict, because there is no profile here to produce one, and
  // it names no certifier as an example, because an example reads as an endorsement.
  landing: {
    tagline: "כשרות לפי הסטנדרט שלך",
    body:
      "אתם קובעים פעם אחת על אילו גופי כשרות אתם סומכים ומה חייב להופיע בתעודה. מאותו רגע כל מסעדה מוצגת מול הסטנדרט שלכם — מתאימה, לא מתאימה, או שאין עדיין ראיה מספקת — ולצד כל תשובה עובדות התעודה שמאחוריה. האפליקציה לא מחליטה מה כשר: אתם מחליטים, והיא מציגה את הראיות.",
    cta: "הגדרת פרופיל כשרות",
    browse: "או לעיין במסעדות שלמטה",
    citiesTitle: "מסעדות לפי עיר",
    restaurantCount: (n: number) => (n === 1 ? "מסעדה אחת" : `${n} מסעדות`),
    // The English UI's fallback names for the launch cities, keyed by the records'
    // own `city_he`, used only when the directory carries no `city_en`. Empty in
    // Hebrew: the heading is always `city_he` there.
    cityNames: {} as Record<string, string>,
    noCertificate: "לא רשומה תעודת כשרות",
    loading: "טוענים את רשימת המסעדות…",
    // No count here: the landing's count groups by `city_he`, the city page's by
    // `city_slug`, and the two need not agree.
    showAll: "לכל המסעדות בעיר",
    footer:
      "העובדות כפי שנרשמו בכל תעודה. הגדירו פרופיל כדי לראות אם מקום מתאים לסטנדרט שלכם.",
  },

  // The city and certifier directory pages (views/CityDirectory.tsx,
  // views/CertifierDirectory.tsx): what is on record, counted and listed. A
  // certifier is named as a fact on the certificate, never described.
  directory: {
    breadcrumbs: "ניווט",
    home: "ראשי",
    cityCertifierTitle: (city: string, certifier: string) => `${city} · ${certifier}`,
    cityIntro: (city: string, n: number) =>
      `במאגר שלנו ${n === 1 ? "רשומה" : "רשומות"} ${restaurantsHe(n)} ב${city}.`,
    cityCertifierIntro: (city: string, certifier: string, n: number) =>
      `במאגר שלנו ${n === 1 ? "רשומה" : "רשומות"} ${restaurantsHe(n)} ב${city} ש${certifier} רשום לצידן כגוף הכשרות.`,
    certifierIntro: (certifier: string, n: number, cities: number) =>
      `במאגר שלנו ${n === 1 ? "רשומה" : "רשומות"} ${restaurantsHe(n)} ש${certifier} רשום לצידן כגוף הכשרות, ב${citiesHe(cities)}.`,
    facetsTitle: "לפי גוף כשרות",
    allInCity: (city: string) => `כל המסעדות ב${city}`,
    citiesTitle: "לפי עיר",
    restaurantsTitle: "המסעדות",
    notFoundTitle: "אין דף כזה במאגר",
    notFoundBody:
      "העיר או גוף הכשרות שביקשתם אינם רשומים אצלנו, או שאין להם עדיין מסעדות במאגר. זה חסר בנתונים שלנו — לא אמירה על שום מקום.",
    notFoundHome: "חזרה לעמוד הראשי",
  },

  mockBanner: "נתוני הדגמה — ה־API הציבורי עדיין לא מחובר.",
  units: { km: "ק״מ", m: "מ׳", closesAt: (time: string) => `עד ${time}` },
  // Sunday-first, matching the app's week and the API's `day: 0 = Sunday`.
  weekdays: ["יום ראשון", "יום שני", "יום שלישי", "יום רביעי", "יום חמישי", "יום שישי", "שבת"] as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ],
};

/** Structural contract for every language table. */
export type Strings = typeof he;

const en: Strings = {
  appName: "Kashroot",
  nav: { home: "Home", search: "Search", map: "Map", saved: "Saved", profile: "Profile" },

  onboarding: {
    skip: "Skip",
    presetTitle: "How do you eat?",
    presetLead:
      "Set it once — from now on every restaurant is checked against your standard. You can refine it later.",
    continue: "Continue",
    neutralityNote: "The app never rules on halacha — you choose, we show facts and sources.",
    certifiersTitle: "Which certifiers?",
    certifiersLead: "Tick the bodies you accept. The list is in alphabetical order only.",
    extraRequirements: "Additional requirements",
    extraRequirementsLead:
      "Each requirement must appear explicitly on the certificate to count as met.",
    finish: "Done — show my matches",
    noneSelected: "No certifier selected — without a list there is nothing to check against.",
    selectedCount: (n: number) => `${n} selected`,
  },

  presets: {
    any: { title: "Any certification", subtitle: "Any restaurant with a valid certificate" },
    mehadrin: {
      title: "Rabbanut Mehadrin + Badatzim",
      subtitle: "Rabbanut at Mehadrin level, and every Badatz on the list",
    },
    badatz: { title: "Custom", subtitle: "Pick exactly which certifiers" },
    custom: { title: "Custom", subtitle: "Pick from the full list" },
  },

  home: {
    nearYou: "Searching near",
    changeLocation: "Change where we search from",
    openFilters: "Filter results",
    filtersActive: "Filters on",
    resultsTitle: (n: number) => `${n} restaurants checked for you`,
    resultsSub: "Against your profile · within a short walk or drive",
  },

  filters: {
    title: "Filters",
    kashrut: "Kashrut",
    openNow: "Open now",
    radius: "Radius",
    diet: "Food type",
    rating: "Rating",
    radiusValue: (km: number) => `${km} km`,
    ratingValue: (min: number) => `${min}+`,
    summary: (label: string, n: number) => `${label} · ${n}`,
    certifiersUnavailable: "The certifier list has not loaded yet.",
    clear: "Clear",
    clearAll: "Clear all",
    apply: "Apply",
    close: "Close filters",
  },

  search: {
    searchingNear: "Searching near",
    placeholder: "Search a place, city or restaurant…",
    nearPlaceholder: (name: string) => `Restaurants near ${name}…`,
    cities: "Cities",
    places: "Addresses and places",
    searchNames: (q: string) => `Search restaurants named "${q}"`,
    cityCount: (n: number) => `${n} places`,
    suggestionsLabel: "Search suggestions",
    resultCount: (n: number) => `${n} results`,
  },

  verdict: {
    match: "Matches you",
    matchLong: "Matches your profile",
    noMatch: "Does not match",
    noMatchLong: "Does not match your profile",
    unknown: "Not verified",
    unknownLong: "We don't have enough evidence",
    whyMatch: "Why this matches you",
    whyNoMatch: "Why this does not match you",
    whyUnknown: "What we're missing here",
    unknownHelp:
      "“Not verified” does not mean “not kosher”. It means we hold no verified evidence that meets your profile — and we never guess.",
    noMatchHelp:
      "Going by what was published, the certificate here does not meet what you set. The facts are below.",
    followUp: {
      evidence_stale:
        "Our last check here is too old to rely on. The certificate may well be perfectly valid — we simply haven't looked recently, and we won't guess. You'll get a clear answer the moment we re-verify.",
      no_freshness_evidence:
        "We have never verified this record ourselves, so there is nothing for us to stand behind. That's a gap on our side, not a finding about the business.",
      certificate_expired:
        "It expired and no evidence of renewal has reached us. Plenty of businesses renew on time — we just haven't seen the new certificate yet.",
      certificate_not_yet_valid:
        "The certificate we hold is not in force yet, so it isn't treated as evidence.",
      certificate_pending:
        "The certificate we hold is awaiting verification. Until that's done, we don't rely on it.",
      attribute_unknown:
        "The certificate simply doesn't state what you asked for. It may well hold in practice — but we won't assume it on your behalf.",
      level_unknown:
        "The certificate level was never published, so the minimum you set for this certifier can't be confirmed.",
      no_certificate:
        "We hold no certificate for this business. That doesn't mean it has none — only that we haven't verified one.",
      certificate_state_unrecognized:
        "We don't recognise this certificate's state, so we don't rely on it. That's caution on our part.",
      certifier_not_in_whitelist:
        "This certifier just isn't on your list. Add it in your profile any time and this answer changes immediately.",
      attribute_false:
        "This requirement was explicitly published as not held. That's a fact stated on the certificate, not our assessment.",
      level_below_minimum:
        "The level published on the certificate is below the minimum you set for this certifier. You can change that minimum in your profile.",
      certificate_revoked:
        "The certifier revoked this certificate. That is a fact they published — not a conclusion of ours.",
    },
  },

  fit: {
    label: "Preference fit",
    aria: (score: number) =>
      `Preference fit score ${score} out of 100 — distance, hours and amenities only`,
    explain: "Distance, open now, price range and amenities. Nothing to do with kashrut.",
    components: {
      distance: "Distance",
      open_now: "Open now",
      price: "Price range",
      amenities: "Amenities",
      diet: "Kitchen type",
    },
  },

  restaurant: {
    certificate: "Kashrut certificate",
    validUntil: (date: string) => `Valid until ${date}`,
    noExpiry: "No expiry date published",
    verifiedBy: (who: string) => `Verified by ${who}`,
    neverVerified: "Never verified by us",
    source: "Source",
    sources: {
      certifier_portal: "Certifier portal",
      official_list: "Published official list",
      moderator_verified: "Moderator verification",
      owner_submitted: "Submitted by the owner",
      field_verification: "Field verification",
      restaurant_claim: "The restaurant's own claim",
    },
    otherCertificates: "Other certificates on this record",
    navigateWaze: "Waze",
    navigateGoogle: "Google Maps",
    call: "Call",
    share: "Share",
    linkCopied: "Link copied",
    save: "Save",
    saved: "Saved",
    report: {
      open: "Something inaccurate? Report this business ›",
      button: "Report",
      title: "Report this business",
      lead: "What's inaccurate?",
      messageLabel: "More details (optional)",
      messagePlaceholder: "What did you see there?",
      submit: "Send report",
      sending: "Sending…",
      sent: "Thanks, we'll review it.",
      sentLead: "Reports go to a human reviewer. A report never changes a status by itself.",
      error: "The report wasn't sent. Try again.",
      rateLimited: "Too many attempts. Please try again later.",
      close: "Close",
      types: {
        closed: "Closed",
        no_certificate_displayed: "No certificate displayed",
        different_certifier: "Different certifier",
        expired_certificate: "Certificate expired",
        wrong_details: "Wrong details",
        wrong_hours: "Wrong hours",
        other: "Other",
      },
    },
    photo: {
      upload: "Upload certificate photo",
      uploadHint: "Help others: photograph the kashrut certificate on the wall",
      sheetTitle: "Add a certificate photo",
      sheetLead: "Every photo is checked by a person before it appears, and never changes a status by itself.",
      takePhoto: "Take photo",
      takePhotoHint: "Opens the back camera",
      chooseFile: "Choose from gallery",
      chooseFileHint: "JPEG, PNG or WebP, up to 15 MB",
      cancel: "Cancel",
      previewTitle: "Send this photo?",
      previewAlt: "Preview of your photo",
      previewLead: "Make sure the certifier, business name and expiry date are readable.",
      send: "Send for review",
      retake: "Retake",
      chooseAnother: "Choose another",
      tryAgain: "Try again",
      sentLead: "Thank you! The photo goes to a reviewer. The status doesn't change until it's approved.",
      done: "Done",
      pending: "Pending review",
      uploading: "Uploading…",
      sent: "Sent — pending approval",
      view: "View the certificate photo full size",
      alt: "Kashrut certificate photo",
      close: "Close",
      errors: {
        tooLarge: "That file is too large (15 MB max).",
        badType: "Only images can be uploaded: JPEG, PNG or WebP.",
        exists: "This certificate already has an approved photo.",
        pending: "A photo of this certificate is already awaiting review.",
        network: "No connection. Try again.",
        generic: "Upload failed. Try again.",
        rateLimited: "Too many attempts. Please try again later.",
      },
    },
    hours: {
      title: "Opening hours",
      openNow: "Open now",
      closedNow: "Closed now",
      closedDay: "Closed",
      open24: "Open 24 hours",
      openUntil: (time: string) => `Open until ${time}`,
      opensAt: (time: string) => `Opens at ${time}`,
    },
    gallery: {
      title: "Gallery",
      count: (n: number) => (n === 1 ? "1 photo" : `${n} photos`),
      caption: "Photos from Google",
    },
    details: {
      title: "Details",
      address: "Address",
      phone: "Phone",
      website: "Website",
    },
    navigate: "Navigate",
    googleAttribution: "Photos and opening hours: Google",
    noCertificate: "We hold no certificate for this business.",
  },

  saved: {
    title: "Saved",
    defaultList: "Saved",
    footer:
      "Lists are stored on this device and work offline.\nSharing a list creates a view-only link.",
    offline: "Available offline",
    placesCount: (n: number) => (n === 1 ? "1 place" : `${n} places`),
    matchCount: (n: number) => `${n} match`,
    unknownCount: (n: number) => `${n} unverified`,
    noMatchCount: (n: number) => `${n} don't match`,
    listPhoto: "List photo",
    newList: "New list",
    openList: (name: string) => `Open the list “${name}”`,
    back: "Back to saved",
    share: "Share list",
    listCopied: "List copied",
    shareHeading: (name: string, n: number) =>
      n === 1
        ? `${name} — a place I saved on Kashroot:`
        : `${name} — ${n} places I saved on Kashroot:`,
    shareNote:
      "Open a link and you see its kashrut status against your own profile — not mine.",
    degradeTitle: (list: string) => `Kashrut update in “${list}”`,
    degradeBody: (name: string, why: string, verdict: string) =>
      `“${name}” — ${why}. The status dropped to “${verdict}” until new evidence arrives.`,
    empty: {
      title: "No saved lists yet",
      body: "Start a new list, or save a place with the heart — everything is saved on this device and works offline.",
    },
    listEmpty: {
      title: "This list is still empty",
      body: "Every place you save to this list will appear here.",
    },
    notFound: {
      title: "That list doesn't exist",
      body: "It may have been deleted from this device. Your lists are on the saved screen.",
    },
    removeFromList: "Remove from list",
    deleteList: "Delete list",
    deleteListConfirm: "Delete this list? The places themselves stay in our records.",
    delete: "Delete",
    cancel: "Cancel",
    picker: {
      searchPlaceholder: "Search for a place to add",
      noResults: "No place by that name.",
    },
    create: {
      title: "New list",
      close: "Close",
      nameLabel: "List name",
      namePlaceholder: "e.g. Dinners with the parents",
      nameTaken: "You already have a list with that name.",
      addPlaces: "Add places",
      addPlacesLead: "Pick a few now, or add them later.",
      selected: (n: number) => (n === 1 ? "1 selected" : `${n} selected`),
      submit: "Create list",
    },
    add: {
      title: (list: string) => `Add places to “${list}”`,
      action: "Add places",
      lead: "Every tick is saved right away. Tick again to take a place back out.",
      done: "Done",
    },
    saveTo: {
      title: "Save to list",
      close: "Close",
      createWith: "Create and save",
    },
  },

  profile: {
    title: "Your kashrut profile",
    lead: "Set once — every restaurant is checked against it.",
    certifiers: "Certifiers you accept",
    required: "Required on the certificate",
    edit: "Edit",
    none: "None selected",
    language: "Language",
    notifications: "Notifications",
    notificationsValue: "Saved places only",
    darkMode: "Dark mode",
    darkModeSub: "Easier on the eyes after dark",
    neutrality: "The app never rules on halacha — you choose, we show evidence.",
    resetProfile: "Reset profile",
  },

  map: {
    map: "Map",
    placeholder: (place: string) => `map — ${place}`,
    note: "Only businesses with a mapped location in our records appear here.",
    unavailableTitle: "The map isn't available right now",
    unavailableNoKey: "No maps key is configured for this build. The list works as usual.",
    unavailableError:
      "We couldn't load the map — you may be offline. The list works as usual.",
    toList: "Go to the list",
    youAreHere: "Your location",
    pinsShown: (n: number) => `${n} places on the map`,
    closeCard: "Close card",
  },

  origin: {
    fromDevice: "from your location",
    useMyLocation: "Use my location",
    nearMe: "Near me",
    permission: {
      title: "Turn on location to find kosher places near you",
      reason: "So we can show the places closest to you first.",
      allow: "Allow location",
      typeInstead: "Type a city or address",
      deniedTitle: "Location access is off",
      deniedLead: "Your browser won't ask again on its own. To turn it on:",
      retry: "Try again",
      steps: {
        browser: [
          "Tap the lock icon in the address bar",
          "Choose Location",
          "Set it to Allow, then come back",
        ],
        iosBrowser: [
          "Tap “aA” in the address bar",
          "Choose Website Settings",
          "Set Location to Allow",
        ],
        androidApp: [
          "Open your device's Settings",
          "Go to Apps, then Kashroot",
          "Tap Permissions, then Location",
          "Choose “Allow only while using the app”",
        ],
        iosApp: [
          "Open Settings on your iPhone",
          "Tap Privacy & Security, then Location Services",
          "Tap Safari Websites",
          "Choose While Using the App",
        ],
      },
    },
    notice: {
      timeout: "We couldn't find you in time. Try again.",
      unavailable: "Location isn't available right now.",
      unsupported: "This browser can't share location.",
    },
    locating: "Locating…",
    withinKm: (n: number) => `Within ${n} km`,
    everywhere: "Everywhere",
    searchingEverywhere: "Showing every place in our records",
    searchingInCity: "Searching in",
    privacy: "Your location goes only to our own server. It is never stored or shared.",
    title: "Where should we search from?",
    close: "Close",
    addressLabel: "Address",
    addressPlaceholder: "Street, neighbourhood or city…",
    addressSubmit: "Look up this address",
    searching: "Looking up that address…",
    results: "Addresses found",
    suggestions: "Address suggestions",
    noResults: "We couldn't find that address. Try wording it differently.",
    lookupFailed: "We couldn't look that address up. Check your connection and try again.",
  },

  launch: {
    loading: "Loading your list…",
  },

  states: {
    loading: "Checking against your profile…",
    wakingUp: "Still loading — this is taking longer than usual.",
    loadingShort: "Loading…",
    errorTitle: "We couldn't get an answer",
    errorNetwork: "No connection to the server. Check your connection and try again.",
    errorGeneric: "Something went wrong on our side.",
    retry: "Try again",
    offlineTitle: "You are offline",
    offlineBody: "Showing information saved on this device. The status may have changed since.",
    emptyTitle: "Nothing here matches your profile",
    emptyBody:
      "We found no business in this area with verified evidence meeting what you set. That is the honest answer — not a failure.",
    emptyActionWiden: "Widen the list in your profile",
    emptyActionAll: "Show every place here, unverified included",
    coverageNoteNearby:
      "Not every business in our records has a mapped location yet. Those without one don't appear in a distance search, so this list is partial.",
    coverageNoteEverywhere:
      "Our records don't cover every business yet. What you see here is what we have verified — not everything that exists.",
    loadMore: "Show more",
    emptyQueryTitle: (query: string) => `No results for “${query}”`,
    emptyQueryBody:
      "We match the text exactly as typed, against the name and the address. A different spelling won't be found — Hebrew place names often have two. Try part of the name, or another spelling.",
    emptyQueryAction: "Clear the search",
    nothingHereTitle: (place: string | null): string =>
      place === null ? "No places in our records yet" : `We have no places near ${place} yet`,
    nothingHereBody: (place: string | null): string =>
      place === null
        ? "Our records are still empty. That is a gap in our data — not a statement about any place."
        : "Our corpus does not cover every area yet, and within the chosen radius of this location we have no business at all. That is a gap in our data — not a statement about the place. Widen the radius or change the location.",
    nothingHereAction: "Change where we search from",
    noVerifiedTitle: "Nothing here meets your profile on verified evidence",
    noVerifiedBody:
      "The places below are shown as they are, with whatever we know about each. “Not verified” is not “not kosher” — we simply hold no evidence meeting what you set.",
    notFound: "This business is not in our records.",
    back: "Back",
  },

  notFoundPage: {
    title: "There is no screen here",
    body: "The address you landed on doesn't exist in the app. The link may be old, or have a typo in it.",
    path: (path: string) => `You asked for: ${path}`,
    home: "Go to the home screen",
    back: "Back to the previous screen",
  },

  errorPage: {
    title: "This screen crashed",
    body: "That is on us. Nothing you set is lost — your profile and your saved lists stay on this device.",
    retry: "Reload the screen",
    home: "Go to the home screen",
    devDetails: "Technical details (local builds only)",
  },

  account: {
    signIn: "Sign in",
    openProfile: "Go to your profile",
    openProfileOf: (name: string) => `${name}'s profile`,
    close: "Close",
    cancel: "Cancel",
    notNow: "Not now",
    retry: "Try again",
    failed: "That didn't go through. Check your connection and try again.",
    landingPrompt: "Already have an account?",
    signedInAs: (name: string) => `Signed in as ${name}`,
    signInSheet: {
      title: "Sign in to Kashroot",
      lead: "It's optional — everything works without an account. An account is for sync:",
      benefits: [
        "The same kashrut profile and lists on every device",
        "New phone? Everything is waiting in your account",
        "Nothing syncs until you say so",
      ],
      loading: "Loading Google sign-in…",
      signingIn: "Signing in…",
      unavailable: "Sign-in isn't available right now. You can keep using the app as usual.",
      rejected: "Google didn't confirm the sign-in. Try again.",
      rateLimited: "Too many attempts. Try again later.",
      network: "Can't reach the server. Check your connection and try again.",
    },
    consent: {
      title: "Sync with your account?",
      body: "If you agree, your kashrut profile and saved lists will be stored in your account with us, and will appear on every device you sign in on.",
      detail:
        "A kashrut profile is personal, so until you agree it stays on this device only. You can turn sync off at any time, and the copy in your account is deleted.",
      accept: "Sync",
    },
    conflict: {
      title: "Which profile should we use?",
      lead: "The kashrut profile on this device differs from the one in your account. The one you choose replaces the other, and every restaurant is checked against it.",
      device: "On this device",
      account: "In your account",
      count: (n: number) => (n === 1 ? "1 certifier" : `${n} certifiers`),
      legend: "Highlighted: what appears in only one of them",
      onlyHere: "only here",
      withLevel: (name: string, level: string) => `${name} · ${level}`,
      useDevice: "Use the one on this device",
      useAccount: "Use the one in my account",
      accountUnusable:
        "This profile names a certifier that is no longer in our records, so it can't be used.",
      later: "Decide later",
    },
    foreign: {
      title: "This device holds another account's data",
      body: "The profile and lists on this device belong to a different account, so we won't add them to yours without asking. If they are yours, you can add them. If not, you can remove them from the device and use your account here.",
      warning: "Removing them loses anything that isn't stored in the other account.",
      add: "Add this device's data to my account",
      replace: "Remove and use my account",
    },
    card: {
      label: "Your account",
      signedOutTitle: "Your profile and lists on every device",
      signedOutBody: "Sign in with Google to sync. It's optional — everything works without it.",
      checking: "Checking your account…",
      sync: "Sync",
      syncOffStatus: "Off — your data is on this device only",
      status: {
        idle: "Waiting to sync",
        syncing: "Syncing…",
        synced: "Everything is synced",
        pending: "Changes are waiting to sync",
        error: "Sync didn't work. Your data is safe on this device.",
      },
      tooManyLists: (count: number, max: number) =>
        `Your lists aren't syncing: you have ${count}, and up to ${max} can sync. Delete a few and sync resumes by itself. Everything is saved on this device.`,
      tooManyPlaces: (list: string, count: number, max: number) =>
        `Your lists aren't syncing: “${list}” has ${count} places, and up to ${max} per list can sync. Remove a few from it and sync resumes by itself. Everything is saved on this device.`,
      conflict: "The profile here differs from the one in your account",
      choose: "Choose",
      foreign: "This device holds another account's data, so nothing syncs here",
      signOut: "Sign out",
      delete: "Delete account",
    },
    syncOff: {
      title: "Turn sync off?",
      body: "The copy of your profile and lists in your account will be deleted. What is on this device stays.",
      confirm: "Turn off and delete the copy",
    },
    signOutSheet: {
      title: "Sign out",
      body: "What should happen to the profile and lists on this device?",
      flushing: "Sending your latest changes to your account…",
      unsaved:
        "Some changes didn't reach your account. If you remove the data from this device, they will be lost.",
      deviceOnly:
        "Sync is off, so your data is only here. If you remove it, it will be lost.",
      keep: "Sign out, keep it here",
      remove: "Sign out and remove it",
    },
    deleteSheet: {
      title: "Delete your account?",
      body: "Your account and everything stored in it will be permanently deleted. The profile and lists on this device stay.",
      confirm: "Delete account",
    },
    nudge: {
      label: "Keep your lists",
      title: "Saved on this device",
      body: "Want to be sure you don't lose your lists? Sign in to sync them.",
    },
  },

  install: {
    title: "Install Kashroot?",
    body: "Add it to your home screen for quick access, even without a connection.",
    action: "Install",
    dismiss: "Not now",
  },

  attributes: {
    glatt: "Glatt",
    chalav_yisrael: "Chalav Yisrael",
    pas_yisrael: "Pas Yisrael",
    bishul_yisrael: "Bishul Yisrael",
    yashan: "Yashan",
    kitniyot_pesach: "Kitniyot on Pesach",
    sheruya: "Sheruya",
  },

  levels: { unknown: "Level not published", regular: "Regular", mehadrin: "Mehadrin" },

  diet: {
    meat: "Meat",
    dairy: "Dairy",
    pareve: "Pareve",
    fish: "Fish",
    mixed: "Mixed",
    dairy_pareve: "Dairy/Pareve",
  },

  seo: {
    brandTitle: "Kashroot — kashrut by your own standard",
    siteDescription:
      "Kosher restaurants checked against your own kashrut standard: set once which certifiers you accept and what must appear on the certificate, and every restaurant is shown with the answer and the evidence behind it.",
    onboardingTitle: "Set up your kashrut profile",
    restaurantDescription: (name: string, city: string | null, certifiers: string | null) =>
      [name, city, certifiers ? `Kashrut: ${certifiers}` : "No kashrut certificate on record"]
        .filter(Boolean)
        .join(" · ") +
      " · Certificate facts as published, checked against your own kashrut profile on Kashroot.",
    cityDescription: (city: string, n: number) =>
      `${restaurantsEn(n)} in ${city} with a kashrut certificate on record, by certifier — certificate facts as published, on Kashroot.`,
    cityCertifierDescription: (city: string, certifier: string, n: number) =>
      `${restaurantsEn(n)} in ${city} listed on record with ${certifier} as the certifier — name, address and certificate facts as published, on Kashroot.`,
    certifierDescription: (certifier: string, n: number, cities: number) =>
      `${restaurantsEn(n)} in ${citiesEn(cities)} listed on record with ${certifier} as the certifier — name, address and city as recorded, on Kashroot.`,
  },

  publicRestaurant: {
    ctaTitle: "Does it meet your standard?",
    ctaBody:
      "Set your kashrut profile once — which certifiers you accept and what must appear on the certificate — and see here whether this place meets it, with the evidence.",
    cta: "Set your kashrut profile and check this place",
    factsLead:
      "The certificate facts as published — not a halachic ruling. Whether it suits you depends on your profile.",
    status: "Certificate status",
    states: { active: "Valid", expired: "Expired", revoked: "Revoked", pending: "Awaiting verification" },
    listed: "Stated on the certificate",
    yes: "Yes",
    no: "No",
    nothingListed: "The certificate lists no specific requirements.",
    website: "Website",
    updatedAt: (date: string) => `Record updated ${date}`,
  },

  landing: {
    tagline: "Kashrut by your own standard",
    body:
      "You decide once which certifiers you rely on and what must appear on the certificate. From then on every restaurant is shown against your standard — a match, not a match, or not yet enough evidence to say — with the certificate facts behind each answer. The app never decides what is kosher: you decide, and it shows the evidence.",
    cta: "Set up your kashrut profile",
    browse: "or browse the restaurants below",
    citiesTitle: "Restaurants by city",
    restaurantCount: (n: number) => (n === 1 ? "1 restaurant" : `${n} restaurants`),
    // A fallback for the five launch cities only, used when the directory carries no
    // `city_en` for a city. Keyed by the corpus's exact `city_he` spellings. The
    // corpus currently has no Tel Aviv or Beer Sheva rows, so those two entries are
    // pure fallbacks — spelled as the corpus is expected to spell them.
    cityNames: {
      "ירושלים": "Jerusalem",
      "בני ברק": "Bnei Brak",
      "חיפה": "Haifa",
      "תל אביב-יפו": "Tel Aviv-Yafo",
      "באר שבע": "Beer Sheva",
    },
    noCertificate: "No kashrut certificate on record",
    loading: "Loading the restaurant list…",
    showAll: "Show all in this city",
    footer:
      "Facts as recorded on each certificate. Set your profile to see whether a place matches your standard.",
  },

  directory: {
    breadcrumbs: "Breadcrumb",
    home: "Home",
    cityCertifierTitle: (city: string, certifier: string) => `${city} · ${certifier}`,
    cityIntro: (city: string, n: number) => `Our records hold ${restaurantsEn(n)} in ${city}.`,
    cityCertifierIntro: (city: string, certifier: string, n: number) =>
      `Our records list ${restaurantsEn(n)} in ${city} with ${certifier} as the certifier on record.`,
    certifierIntro: (certifier: string, n: number, cities: number) =>
      `Our records list ${restaurantsEn(n)} with ${certifier} as the certifier on record, in ${citiesEn(cities)}.`,
    facetsTitle: "By certifier",
    allInCity: (city: string) => `All restaurants in ${city}`,
    citiesTitle: "By city",
    restaurantsTitle: "Restaurants",
    notFoundTitle: "No such page in our records",
    notFoundBody:
      "The city or certifier you asked for is not in our records, or has no restaurants in them yet. That is a gap in our data — not a statement about any place.",
    notFoundHome: "Back to the front page",
  },

  mockBanner: "Demo data — the public API is not wired up yet.",
  units: { km: "km", m: "m", closesAt: (time: string) => `until ${time}` },
  weekdays: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ],
};

export const STRINGS: Record<Lang, Strings> = { he, en };
