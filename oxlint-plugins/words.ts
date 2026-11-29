import words from "./words.json" with { type: "json" };

/**
 * The words the naming rules know, by what they are, from words.json, which its test holds sorted,
 * lowercase and without a word in two lists. They're the project's choices, not a dictionary: a
 * dictionary takes nearly every noun for a verb too, and would let `blockDay` pass as a function
 * name.
 */

/**
 * The verbs a function name may start with. When a name starts with a verb that's missing, add it
 * to words.json instead of disabling a rule; when it starts with a word that isn't a verb, rename
 * the function. `layout` stands for "lay out", as in `layoutWeek`, which reads better than
 * `layOutWeek`.
 */
export const VERBS: ReadonlySet<string> = new Set(words.verbs);

/** The auxiliary verbs a boolean starts with, as a question: `isOpen`, `hasName`, `canSave`. */
export const AUXILIARY_VERBS: ReadonlySet<string> = new Set(words.auxiliaryVerbs);

/** Words that join a verb to what follows without naming a thing: `closeForReload`. */
export const PREPOSITIONS: ReadonlySet<string> = new Set(words.prepositions);

/** The preposition an event handler starts with, after the platform's `onclick`: `onMove`. */
export const HANDLER_PREPOSITION = "on";
