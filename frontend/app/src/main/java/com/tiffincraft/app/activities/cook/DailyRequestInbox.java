package com.tiffincraft.app.activities.cook;

import android.view.LayoutInflater;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import com.google.android.material.button.MaterialButton;
import com.google.android.material.dialog.MaterialAlertDialogBuilder;
import com.google.gson.JsonObject;
import com.tiffincraft.app.R;
import com.tiffincraft.app.api.ApiService;
import com.tiffincraft.app.models.*;
import com.tiffincraft.app.session.SessionManager;
import com.tiffincraft.app.utils.ApiErrorMessage;
import com.tiffincraft.app.utils.DeliveryDateUtils;
import retrofit2.Call;
import retrofit2.Callback;
import retrofit2.Response;

/** Daily hub inbox. Uses the existing authoritative request endpoints and their cutoff checks. */
final class DailyRequestInbox {
    private final AppCompatActivity activity;
    private final LinearLayout host;
    private final ApiService api;
    private final SessionManager session;
    private final Runnable refresh;
    private boolean sending;
    private int generation;
    private final java.util.List<Runnable> deadlineUpdates = new java.util.ArrayList<>();
    void updateDeadlines() { for (Runnable update : deadlineUpdates) update.run(); }

    DailyRequestInbox(AppCompatActivity activity, LinearLayout host, ApiService api,
                      SessionManager session, Runnable refresh) {
        this.activity = activity;
        this.host = host;
        this.api = api;
        this.session = session;
        this.refresh = refresh;
    }

    private String token() { return "Bearer " + session.getToken(); }
    private String t(String english) { return CookWorkspaceText.text(activity, english); }
    private boolean current(int id) {
        return id == generation && !activity.isFinishing() && !activity.isDestroyed();
    }

    void load() {
        int id = ++generation;
        host.removeAllViews();
        deadlineUpdates.clear();
        TextView heading = label(host, t("Needs your answer — all upcoming dates"));
        heading.setTextSize(18);
        LinearLayout subscriptions = section(t("Loading subscription requests…"));
        LinearLayout changes = section(t("Loading meal changes…"));
        api.getCookSubscriptionRequests(token(), "requested").enqueue(new Callback<SubscriptionRequestsResponse>() {
            public void onResponse(Call<SubscriptionRequestsResponse> call, Response<SubscriptionRequestsResponse> response) {
                if (!current(id)) return;
                subscriptions.removeAllViews();
                if (!response.isSuccessful() || response.body() == null || !response.body().isSuccess()) {
                    label(subscriptions, t("Could not load subscription requests. Pull down to retry."));
                    return;
                }
                java.util.List<SubscriptionRequestsResponse.Item> items = response.body().getRequests();
                if (items == null || items.isEmpty()) label(subscriptions, t("No new subscription requests."));
                else for (SubscriptionRequestsResponse.Item item : items) {
                    String detail = item.getStartDate() == null ? t("Start date to be confirmed")
                            : t("Starts ") + DeliveryDateUtils.formatLongDate(item.getStartDate());
                    if (item.getDurationDays() > 0) detail += " · " + item.getDurationDays() + t(" days");
                    if (item.getTotalAmount() != null) detail += "\n"
                            + com.tiffincraft.app.utils.CurrencyUtils.formatRupees(item.getTotalAmount());
                    card(subscriptions, item.getCustomerName(), t("New subscription · ") + item.getPlanName(), detail,
                            item.getId(), false);
                }
            }
            public void onFailure(Call<SubscriptionRequestsResponse> call, Throwable error) {
                if (!current(id)) return;
                subscriptions.removeAllViews();
                label(subscriptions, t("Subscription requests unavailable. Check your connection and pull down to retry."));
            }
        });
        api.getCookCustomMealRequests(token()).enqueue(new Callback<CustomMealsResponse>() {
            public void onResponse(Call<CustomMealsResponse> call, Response<CustomMealsResponse> response) {
                if (!current(id)) return;
                changes.removeAllViews();
                if (!response.isSuccessful() || response.body() == null || !response.body().isSuccess()) {
                    label(changes, t("Could not load meal changes. Pull down to retry."));
                    return;
                }
                int count = 0;
                if (response.body().getRequests() != null) for (CustomMeal item : response.body().getRequests()) {
                    if (!item.isPending()) continue;
                    count++;
                    View row = card(changes, item.getCustomerName(), t("Meal change · ") + item.getPlanName(),
                            t("For ") + DeliveryDateUtils.formatLongDate(item.getDeliveryDate()) + "\n"
                                    + CookWorkspaceText.mealDescription(item) + t("\nNot yet approved. Applies to this day only."),
                            item.getRequestId(), true);
                    TextView details = row.findViewById(R.id.tvRequestDetails);
                    String copy = details.getText().toString();
                    if (item.getCutoffLabel() != null) copy += "\n" + t("Deadline (Nepal time): ")
                            + item.getCutoffDate() + " · " + item.getCutoffLabel();
                    final String original = copy;
                    final long expiry = item.getMsUntilCutoff() == null ? Long.MAX_VALUE
                            : android.os.SystemClock.elapsedRealtime() + item.getMsUntilCutoff();
                    Runnable update = () -> {
                        boolean allowed = item.canRespond() && android.os.SystemClock.elapsedRealtime() < expiry;
                        row.findViewById(R.id.btnReviewSubscriptionRequest).setEnabled(allowed);
                        row.findViewById(R.id.btnRejectSubscriptionRequest).setEnabled(allowed);
                        details.setText(original + (allowed ? "" : "\n" + t("Deadline passed. The usual meal stays unchanged.")));
                    };
                    deadlineUpdates.add(update);
                    update.run();
                }
                if (count == 0) label(changes, t("No meal changes waiting for your answer."));
            }
            public void onFailure(Call<CustomMealsResponse> call, Throwable error) {
                if (!current(id)) return;
                changes.removeAllViews();
                label(changes, t("Meal changes unavailable. Check your connection and pull down to retry."));
            }
        });
    }

    private LinearLayout section(String text) {
        LinearLayout section = new LinearLayout(activity);
        section.setOrientation(LinearLayout.VERTICAL);
        host.addView(section);
        label(section, text);
        return section;
    }

    private TextView label(LinearLayout parent, String text) {
        TextView label = new TextView(activity);
        label.setText(text);
        label.setTextColor(activity.getColor(R.color.text_ink));
        label.setTextSize(14);
        label.setPadding(0, 12, 0, 12);
        parent.addView(label);
        return label;
    }

    private View card(LinearLayout parent, String customer, String title, String details, int requestId, boolean meal) {
        View row = LayoutInflater.from(activity).inflate(R.layout.item_daily_request, parent, false);
        ((TextView) row.findViewById(R.id.tvRequestCustomerName)).setText(customer == null ? t("Customer") : customer);
        ((TextView) row.findViewById(R.id.tvRequestPlan)).setText(title);
        ((TextView) row.findViewById(R.id.tvRequestDetails)).setText(details);
        MaterialButton accept = row.findViewById(R.id.btnReviewSubscriptionRequest);
        MaterialButton decline = row.findViewById(R.id.btnRejectSubscriptionRequest);
        accept.setText("Accept");
        decline.setText("Decline");
        decline.setTextColor(activity.getColor(R.color.error_red));
        accept.setOnClickListener(v -> confirm(customer, details, requestId, meal, true));
        decline.setOnClickListener(v -> confirm(customer, details, requestId, meal, false));
        parent.addView(row);
        return row;
    }

    private void confirm(String customer, String details, int id, boolean meal, boolean accept) {
        if (sending) return;
        String effect = meal ? (accept ? t("This replaces the usual meal for this day only.")
                : t("The usual plan meal stays unchanged."))
                : (accept ? t("The customer can now continue to payment. This does not mark them as paid.")
                : t("The customer will be told the subscription request was declined."));
        AlertDialog dialog = new MaterialAlertDialogBuilder(activity)
                .setTitle(accept ? t("Accept this request?") : t("Decline this request?"))
                .setMessage((customer == null ? t("Customer") : customer) + "\n" + details + "\n\n" + effect)
                .setNegativeButton(t("Go back"), null)
                .setPositiveButton(accept ? t("Accept") : t("Decline"), (d, which) -> send(id, meal, accept)).create();
        dialog.setOnShowListener(d -> {
            dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setTextColor(activity.getColor(R.color.text_secondary));
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setTextColor(activity.getColor(
                    accept ? R.color.green_primary_dark : R.color.error_red));
        });
        dialog.show();
    }

    private void send(int id, boolean meal, boolean accept) {
        if (sending) return;
        sending = true;
        JsonObject body = new JsonObject();
        body.addProperty("action", accept ? "accept" : meal ? "decline" : "reject");
        Call<SubscriptionActionResponse> call = meal ? api.respondToCustomMealRequest(token(), id, body)
                : api.respondToSubscriptionRequest(token(), id, body);
        call.enqueue(new Callback<SubscriptionActionResponse>() {
            public void onResponse(Call<SubscriptionActionResponse> call, Response<SubscriptionActionResponse> response) {
                sending = false;
                if (activity.isFinishing() || activity.isDestroyed()) return;
                boolean ok = response.isSuccessful() && response.body() != null && response.body().isSuccess();
                String message = ok ? response.body().getMessage()
                        : ApiErrorMessage.from(response, t("Could not update this request. Refresh and try again."));
                Toast.makeText(activity, message == null ? t("Request updated.") : message, Toast.LENGTH_LONG).show();
                refresh.run();
            }
            public void onFailure(Call<SubscriptionActionResponse> call, Throwable error) {
                sending = false;
                if (activity.isFinishing() || activity.isDestroyed()) return;
                Toast.makeText(activity, t("Could not confirm the result. Refresh before trying again."), Toast.LENGTH_LONG).show();
                refresh.run();
            }
        });
    }
}
