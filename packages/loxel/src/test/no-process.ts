/**
 * A process number for made-up processes. It is above the highest one macOS and Linux give, so a
 * signal sent to it by mistake reaches nothing. A small number would be a real process.
 */
export const NO_PROCESS = 2_147_483_647;
