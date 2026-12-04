package com.tiffincraft.app.activities.cook;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.widget.ArrayAdapter;
import android.widget.LinearLayout;
import android.widget.Spinner;
import android.widget.TextView;
import android.widget.Toast;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import com.google.android.material.dialog.MaterialAlertDialogBuilder;
import com.google.android.material.switchmaterial.SwitchMaterial;
import com.google.gson.JsonObject;
import com.tiffincraft.app.api.ApiService;
import com.tiffincraft.app.session.SessionManager;
import java.util.Locale;
import retrofit2.Call;
import retrofit2.Callback;
import retrofit2.Response;

/** Per-account workspace language and a replayable, four-step orientation. */
final class CookWorkspaceGuide {
    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("cook_workspace_" + new SessionManager(context).getUserId(), Context.MODE_PRIVATE);
    }
    static String language(Context context) { return preferences(context).getString("language", "en"); }
    static Context localized(Context context) {
        Configuration config = new Configuration(context.getResources().getConfiguration());
        config.setLocale(Locale.forLanguageTag(language(context)));
        return context.createConfigurationContext(config);
    }
    static void chooseLanguage(AppCompatActivity activity) {
        new MaterialAlertDialogBuilder(activity).setTitle("Language / भाषा")
                .setSingleChoiceItems(new String[]{"English", "नेपाली"}, "ne".equals(language(activity)) ? 1 : 0,
                        (dialog, index) -> {
                            preferences(activity).edit().putString("language", index == 1 ? "ne" : "en").apply();
                            dialog.dismiss();
                            activity.recreate();
                        }).setNegativeButton("Close / बन्द गर्नुहोस्", null).show();
    }
    static void firstVisit(AppCompatActivity activity) {
        if (!preferences(activity).getBoolean("guide_seen_v1", false)) show(activity, 0);
    }
    static void show(AppCompatActivity activity, int step) {
        String[] titles = {"1. Answer requests", "2. Check what to cook", "3. Deliver and confirm", "4. Plan ahead"};
        String[] messages = {
            "Start with Needs your answer. Accept or decline here. Accepting a subscription lets the customer pay; it does not verify payment.",
            "Prepare only the meals in Prepare these meals. Cook instead means the meal change was accepted. An unanswered change does not replace the usual meal.",
            "Open View delivery / update for the correct customer and date. Mark the meal sent when it leaves. The customer confirms receipt. Skipped and unavailable days are not cooking tasks.",
            "Check the displayed Nepal-time deadline before changing a day. Closing the kitchen affects every subscriber on that date. Use a customer's delivery screen for one person. Enable optional daily reminders in Reminder settings."
        };
        MaterialAlertDialogBuilder builder = new MaterialAlertDialogBuilder(activity)
                .setTitle(t(activity, titles[step])).setMessage(t(activity, messages[step]))
                .setPositiveButton(t(activity, step == 3 ? "Got it" : "Next"), (dialog, which) -> {
                    if (step == 3) preferences(activity).edit().putBoolean("guide_seen_v1", true).apply();
                    else show(activity, step + 1);
                }).setNegativeButton(t(activity, "Skip guide"), (dialog, which) ->
                        preferences(activity).edit().putBoolean("guide_seen_v1", true).apply());
        if (step > 0) builder.setNeutralButton(t(activity, "Back"), (dialog, which) -> show(activity, step - 1));
        else builder.setNeutralButton("English / नेपाली", (dialog, which) -> chooseLanguage(activity));
        AlertDialog guide = builder.create();
        guide.setOnShowListener(dialog -> {
            guide.getButton(AlertDialog.BUTTON_NEGATIVE).setTextColor(activity.getColor(com.tiffincraft.app.R.color.text_secondary));
            guide.getButton(AlertDialog.BUTTON_NEUTRAL).setTextColor(android.graphics.Color.rgb(21, 101, 192));
        });
        guide.show();
    }

    static void reminderSettings(AppCompatActivity activity, ApiService api) {
        Toast.makeText(activity, t(activity, "Loading settings…"), Toast.LENGTH_SHORT).show();
        String token = "Bearer " + new SessionManager(activity).getToken();
        api.getCookWorkspacePreferences(token).enqueue(new Callback<JsonObject>() {
            public void onResponse(Call<JsonObject> call, Response<JsonObject> response) {
                if (activity.isFinishing() || activity.isDestroyed()) return;
                if (!response.isSuccessful() || response.body() == null || !response.body().has("preferences")) {
                    Toast.makeText(activity, t(activity, "Settings unavailable. Try again later."), Toast.LENGTH_LONG).show();
                    return;
                }
                JsonObject pref = response.body().getAsJsonObject("preferences");
                LinearLayout view = new LinearLayout(activity);
                view.setOrientation(LinearLayout.VERTICAL);
                int pad = (int) (24 * activity.getResources().getDisplayMetrics().density);
                view.setPadding(pad, 0, pad, 0);
                SwitchMaterial enabled = new SwitchMaterial(activity);
                enabled.setText(t(activity, "Remind me about unanswered requests"));
                enabled.setChecked(pref.get("reminders_enabled").getAsBoolean());
                view.addView(enabled);
                TextView explanation = new TextView(activity);
                explanation.setText(t(activity, "One summary per day, only when requests are waiting. Times are Nepal time. Reminders do not extend a deadline."));
                view.addView(explanation);
                Spinner hour = new Spinner(activity);
                String[] hours = new String[12];
                for (int i = 0; i < hours.length; i++) hours[i] = String.format(Locale.ROOT, "%02d:00", i + 8);
                hour.setAdapter(new ArrayAdapter<>(activity, android.R.layout.simple_spinner_dropdown_item, hours));
                hour.setSelection(Math.max(0, Math.min(11, pref.get("reminder_hour").getAsInt() - 8)));
                view.addView(hour);
                AlertDialog dialog = new MaterialAlertDialogBuilder(activity).setTitle(t(activity, "Reminder settings"))
                        .setView(view).setNegativeButton(t(activity, "Go back"), null)
                        .setPositiveButton(t(activity, "Save settings"), null).create();
                dialog.setOnShowListener(d -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
                    JsonObject body = new JsonObject();
                    body.addProperty("reminders_enabled", enabled.isChecked());
                    body.addProperty("reminder_hour", hour.getSelectedItemPosition() + 8);
                    body.addProperty("language", language(activity));
                    dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(false);
                    api.saveCookWorkspacePreferences(token, body).enqueue(new Callback<JsonObject>() {
                        public void onResponse(Call<JsonObject> call, Response<JsonObject> response) {
                            if (activity.isFinishing() || activity.isDestroyed()) return;
                            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
                            boolean success = response.isSuccessful() && response.body() != null
                                    && response.body().has("success") && response.body().get("success").getAsBoolean();
                            Toast.makeText(activity, t(activity, success ? "Settings saved." : "Settings were not saved. Please retry."), Toast.LENGTH_LONG).show();
                            if (success) {
                                dialog.dismiss();
                                if (enabled.isChecked() && android.os.Build.VERSION.SDK_INT >= 33
                                        && activity.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                                            != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                                    activity.requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 831);
                                }
                            }
                        }
                        public void onFailure(Call<JsonObject> call, Throwable error) {
                            if (activity.isFinishing() || activity.isDestroyed()) return;
                            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
                            Toast.makeText(activity, t(activity, "Settings were not saved. Please retry."), Toast.LENGTH_LONG).show();
                        }
                    });
                }));
                dialog.show();
            }
            public void onFailure(Call<JsonObject> call, Throwable error) {
                if (!activity.isFinishing() && !activity.isDestroyed())
                    Toast.makeText(activity, t(activity, "Settings unavailable. Try again later."), Toast.LENGTH_LONG).show();
            }
        });
    }
    private static String t(Context context, String english) { return CookWorkspaceText.text(context, english); }
}
