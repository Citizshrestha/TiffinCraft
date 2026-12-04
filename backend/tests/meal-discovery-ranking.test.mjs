import assert from "node:assert/strict";
import test from "node:test";
import { distanceKm, diversifyByCook, rankMealDiscovery } from "../utils/mealDiscoveryRanking.js";

const meal = (id, cookId, overrides = {}) => ({
    id,
    cook_id: cookId,
    name: `Meal ${id}`,
    category_slugs: ["lunch"],
    cook_rating: 5,
    cook_review_count: 1,
    completed_order_units: 0,
    recent_order_units: 0,
    cook_favorite_count: 0,
    preparation_time: 30,
    latitude: null,
    longitude: null,
    ...overrides
});

test("popular ranking favors proven completed demand over a newer zero-order meal", () => {
    const proven = meal(10, 1, { completed_order_units: 12, recent_order_units: 8 });
    const newMeal = meal(99, 2);
    const result = rankMealDiscovery([newMeal, proven]);
    assert.equal(result.popular[0].id, proven.id);
    assert.equal(result.popular[0].is_bestseller, true);
});

test("popular results do not allow more than two consecutive meals from one cook", () => {
    const input = [
        meal(1, 1, { recent_order_units: 10 }),
        meal(2, 1, { recent_order_units: 9 }),
        meal(3, 1, { recent_order_units: 8 }),
        meal(4, 2, { recent_order_units: 1 })
    ];
    const result = diversifyByCook(input, 2);
    assert.deepEqual(result.map(item => item.cook_id), [1, 1, 2, 1]);
});

test("recommendations use category history and favorite-cook affinity", () => {
    const categoryMatch = meal(1, 1, { category_slugs: ["dinner"] });
    const favoriteMatch = meal(2, 2, { category_slugs: ["snacks"] });
    const unrelated = meal(3, 3, { category_slugs: ["beverages"], recent_order_units: 2 });
    const result = rankMealDiscovery([unrelated, categoryMatch, favoriteMatch], {
        categoryPreferences: { dinner: 10 },
        favoriteCookIds: [2]
    }, new Date("2026-09-08T06:00:00Z"));

    assert.equal(result.personalized, true);
    assert.deepEqual(new Set(result.recommended.slice(0, 2).map(item => item.id)), new Set([1, 2]));
    assert.equal(result.recommended.find(item => item.id === 2).is_favorite, true);
});

test("missing customer coordinates never produce fake proximity", () => {
    const result = rankMealDiscovery([meal(1, 1)], { latitude: null, longitude: null });
    assert.equal(result.locationApplied, false);
    assert.equal(result.popular[0].distance_km, null);
    assert.equal(distanceKm(null, null, 27.7, 84.4), null);
});
