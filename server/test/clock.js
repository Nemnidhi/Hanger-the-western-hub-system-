// Loaded before every test file (see the "test" script). The COD risk score adds a point for orders
// placed between midnight and 6 am IST, which tipped the order, courier and conversion tests into
// "confirm first" when the suite ran at night. Between midnight and 6 am IST this moves the test
// process's clock forward to about noon IST; it keeps ticking, and it only ever moves forward, so
// MongoDB's TTL indexes never expire anything early. In the daytime it changes nothing.
//
// TEST_IST_HOUR=2 npm test runs the suite as if it were that hour in IST (to check the night case).

const RealDate = globalThis.Date;
const istHourNow = () => {
  const now = new RealDate();
  return ((now.getUTCHours() * 60 + now.getUTCMinutes() + 330) % 1440) / 60;
};

const forced = process.env.TEST_IST_HOUR;
const targetHour = forced !== undefined && forced !== "" ? Number(forced) : istHourNow() < 6 ? 12 : null;

if (targetHour !== null && Number.isFinite(targetHour)) {
  const offset = (((targetHour - istHourNow()) % 24) + 24) % 24 * 3_600_000;

  class ShiftedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...args);
    }
    static now() {
      return RealDate.now() + offset;
    }
    static [Symbol.hasInstance](value) {
      return value instanceof RealDate;
    }
  }

  // Mongoose recognises `type: Date` in a schema by the constructor's name.
  Object.defineProperty(ShiftedDate, "name", { value: "Date" });
  // Date() called without new returns the time as a string, as the real one does.
  globalThis.Date = new Proxy(ShiftedDate, { apply: () => new ShiftedDate().toString() });
}
