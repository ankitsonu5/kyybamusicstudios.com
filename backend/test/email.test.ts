import test from "node:test";
import assert from "node:assert/strict";
import { customerEmail, icsFile, studioEmail, type ConfirmationInput } from "../src/emails/confirmation.ts";

const booking: ConfirmationInput = {
  kind: "studio", id: "6f1c2a9e-1111-4222-8333-944455556666", reference: "KM-ABC123",
  name: "Jay <script>alert(1)</script> Doe", email: "jay@example.test", phone: "404", notes: "<b>hi</b>",
  title: "A Room", date: "2026-12-14", startMinute: 780, endMinute: 960, hours: 3,
  paidCents: 25500, balanceCents: 0, currency: "usd", bookingUrl: "https://kyybamusicstudios.com/booking/success/?booking=x",
};
const wording = { subject: "Booked {room} {date}\nBcc: evil@example.test", heading: "Hi {name}", intro: "See you {date} at {time}.", beforeYouCome: "Tip one\n\nTip two", signOff: "Bye" };

test("customer email fills placeholders and escapes every value", () => {
  const e = customerEmail(booking, wording);
  assert.equal(e.subject, "Booked A Room Monday, December 14, 2026 Bcc: evil@example.test"); // no header line break
  assert.ok(!e.html.includes("<script>"));
  assert.match(e.html, /Hi Jay/);
  assert.match(e.html, /See you Monday, December 14, 2026 at 1:00 PM – 4:00 PM\./);
  assert.match(e.html, /\$255\.00/);
  assert.match(e.html, /calendar\.google\.com\/calendar\/render\?action=TEMPLATE/);
  assert.match(e.html, /<li[^>]*>Tip one<\/li><li[^>]*>Tip two<\/li>/);
  assert.match(e.text, /Date: Monday, December 14, 2026/);
});

test("studio copy includes customer details, escaped", () => {
  const e = studioEmail(booking);
  assert.match(e.subject, /^New booking: A Room, Monday, December 14, 2026 1:00 PM \(KM-ABC123\)$/);
  assert.ok(e.html.includes("&lt;b&gt;hi&lt;/b&gt;"));
  assert.match(e.text, /Email: jay@example\.test/);
});

test("calendar invite uses Atlanta time and escapes text", () => {
  const ics = icsFile(booking, new Date("2026-12-01T00:00:00Z"));
  assert.match(ics, /\r\nDTSTART;TZID=America\/New_York:20261214T130000\r\n/);
  assert.match(ics, /\r\nDTEND;TZID=America\/New_York:20261214T160000\r\n/);
  assert.match(ics, /LOCATION:112 Centennial Olympic Park Dr SW\\, Atlanta\\, GA 30313/);
  assert.match(ics, /UID:6f1c2a9e-1111-4222-8333-944455556666@kyybamusicstudios\.com/);
});
