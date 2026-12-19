/** Journey navigation: the footer asks the request form to save, and the form moves on once the save succeeds. */
export const JOURNEY_GO_EVENT = "araf:journey-go";
export interface JourneyGo {
  href: string;
}
/** Fired by the request form when a save started by the journey footer did not go through. */
export const JOURNEY_FAIL_EVENT = "araf:journey-fail";
