/** Times of the last day, for the history of the Resource Monitor. */

const TIME = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** For example `4:40 PM`. */
export const formatTime = (at: number): string => TIME.format(at);

export const isToday = (at: number): boolean =>
  new Date(at).toDateString() === new Date().toDateString();
