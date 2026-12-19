import { redirect } from "next/navigation";

/** The journey now opens full screen at /journey/[id]. */
export default async function OldJourney({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ step?: string }> }) {
  const { id } = await params;
  const step = (await searchParams).step;
  redirect(`/journey/${id}${step ? `?step=${encodeURIComponent(step)}` : ""}`);
}
