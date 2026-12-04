package com.tiffincraft.app.activities.cook;

import android.content.Context;
import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;

/** Stable resource keys for workspace copy; customer-provided content is never translated. */
final class CookWorkspaceText {
    static String mealDescription(com.tiffincraft.app.models.CustomMeal meal) {
        String description = meal.describe();
        String note = meal.getNote();
        return meal.getMealName() != null && note != null && !note.trim().isEmpty()
                && !description.equals(note) ? description + " — " + note : description;
    }
    static String text(Context context, String english) {
        int id = context.getResources().getIdentifier("cw_" + Integer.toUnsignedString(english.hashCode(), 16),
                "string", context.getPackageName());
        return id == 0 ? english : context.getString(id);
    }
    static void translateLayout(View view) {
        if (view.getContentDescription() != null)
            view.setContentDescription(text(view.getContext(), view.getContentDescription().toString()));
        if (view instanceof TextView) {
            TextView text = (TextView) view;
            text.setText(text(view.getContext(), text.getText().toString()));
        }
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) translateLayout(group.getChildAt(i));
        }
    }
}
