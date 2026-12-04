import { expect, it } from "vitest";

import { estimateBookShipping, reviewShippingEstimate, type ShippingSpecs } from "./shipping-estimate";

const specs: ShippingSpecs = {
  widthMm: 150,
  heightMm: 200,
  textPages: 200,
  copies: 1000,
  textPaper: "100 g/m² uncoated",
  coverPaper: "250 gsm gloss",
  binding: "Perfect bound",
};
const rates = { currency: "USD", ratePerCbm: 189, handlingFee: 40 };

it("uses leaves, paper caliper, trim, and copies to price freight plus one handling fee", () => {
  // 100 leaves at 122 µm plus two 200 µm covers = 12.6 mm before packing.
  const estimate = estimateBookShipping(specs, rates);
  expect(estimate?.thicknessMm).toBeCloseTo(12.6);
  expect(estimate?.volumeCbm).toBeCloseTo(0.4347);
  expect(estimate).toMatchObject({ freightCents: 8216, handlingCents: 4000, totalCents: 12216 });
});

it("uses the supplied sheet thickness and accounts for hardcover boards and overhang", () => {
  const estimate = estimateBookShipping({ ...specs, textPages: 201, textPaper: "100 gsm, 150 µm", binding: "Case-bound" }, rates);
  expect(estimate?.thicknessMm).toBeCloseTo(21.15);
  expect(estimate?.volumeCbm).toBeCloseTo(0.78162786, 8);
});

it("uses measured packed volume directly and rejects stale amounts and currency mismatches", () => {
  const incomplete = { ...specs, widthMm: 0, textPages: 0, copies: 0 };
  expect(estimateBookShipping(incomplete, rates)).toBeNull();
  const input = { specs: { ...incomplete, packedCbm: 1.25 }, expectedTotalCents: 27625 };
  expect(reviewShippingEstimate(input, rates, "USD")).toMatchObject({ amount: "276.25" });
  expect(reviewShippingEstimate(input, rates, "EUR")).toHaveProperty("error");
  expect(reviewShippingEstimate(input, { ...rates, handlingFee: 41 }, "USD")).toHaveProperty("error");
});
