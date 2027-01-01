/**
 * Dienstag events data.
 * type: "rsvp" | "tickets" | "members_only" | "free"
 * status: "upcoming" | "past" | "cancelled" | "sold_out"
 */
export const events = [
  {
    id: "grand-opening",
    title: "Grand Opening",
    tagline: "The Tuesday Circle begins.",
    date: "2027-01-20",
    time_start: "5:00 PM",
    time_end:   "10:00 PM",
    doors:      "4:30 PM",
    location:   "680 Mead Drive, Suite 5 — North Liberty, Iowa",
    location_note: "Inside WineStyles. Free parking on site.",
    type: "rsvp",
    status: "upcoming",
    rsvp_deadline: "2027-01-15",
    capacity: 80,
    description: `Join us for the inaugural evening of Dienstag Cigar Lounge — North Liberty's first members-only cigar experience. On January 20th, the doors open for the first time to founding members, their guests, and those curious about what Dienstag is becoming.

The evening will feature complimentary cigars for the first 50 guests, a hosted first drink at the full bar next door in WineStyles, live acoustic guitar, and the chance to meet the team and your fellow founding members before anyone else.

This is the night the lounge comes to life. Space is limited to 80 guests.`,
    highlights: [
      "Complimentary cigar for the first 50 guests",
      "Hosted first drink at WineStyles bar",
      "Live acoustic guitar 5–8 PM",
      "Meet the founding members",
      "Exclusive first look at the locker room",
      "Founder membership applications accepted on site",
    ],
    dress_code: "Smart casual to cocktail",
    age_restriction: "21+ with valid ID",
    contact: "membership@dienstagcigars.com",
    featured: true,
  },
];

export function getEvent(id) {
  return events.find((e) => e.id === id) || null;
}

export function upcomingEvents() {
  const now = new Date().toISOString().slice(0, 10);
  return events.filter((e) => e.status === "upcoming" && e.date >= now);
}
