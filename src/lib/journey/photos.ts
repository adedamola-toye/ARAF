/** Business photos on the documents screen: the angles the RM can choose and what the product needs. */
export interface JourneyPhotos {
  /** Every angle the RM can choose, with whether one is on file. */
  angles: { code: string; label: string; has: boolean }[];
  /** Distinct angles the product needs, and how many are on file. */
  required: number;
  distinct: number;
  rmPhotoRequired: boolean;
  rmPhotoPresent: boolean;
}
/** Photos still needed: the distinct angles short, plus the RM with the business when required. */
export const photosLeft = (p: JourneyPhotos) => Math.max(0, p.required - p.distinct) + (p.rmPhotoRequired && !p.rmPhotoPresent ? 1 : 0);
