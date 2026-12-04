package com.tiffincraft.app.activities.order;

import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.Spinner;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.cardview.widget.CardView;

import com.bumptech.glide.Glide;
import com.bumptech.glide.request.target.CustomTarget;
import com.bumptech.glide.request.transition.Transition;
import com.google.android.material.snackbar.Snackbar;
import com.google.gson.JsonObject;
import com.tiffincraft.app.R;
import com.tiffincraft.app.activities.common.RateReviewActivity;
import com.tiffincraft.app.api.ApiService;
import com.tiffincraft.app.api.RetrofitClient;
import com.tiffincraft.app.databinding.ActivityOrderDetailsCustomerBinding;
import com.tiffincraft.app.models.Order;
import com.tiffincraft.app.models.OrderResponse;
import com.tiffincraft.app.models.RegisterResponse;
import com.tiffincraft.app.models.Review;
import com.tiffincraft.app.models.ReviewResponse;
import com.tiffincraft.app.models.UploadResponse;
import com.tiffincraft.app.session.SessionManager;
import com.tiffincraft.app.utils.CurrencyUtils;
import com.tiffincraft.app.utils.ImageUrlHelper;
import com.tiffincraft.app.utils.ImageUtils;
import com.tiffincraft.app.utils.PaymentScreenshotConfirmationDialog;
import com.tiffincraft.app.utils.TimeFormat;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;

import okhttp3.MediaType;
import okhttp3.MultipartBody;
import okhttp3.RequestBody;
import retrofit2.Call;
import retrofit2.Callback;
import retrofit2.Response;

public class OrderDetailsCustomerActivity extends AppCompatActivity {

    private ActivityOrderDetailsCustomerBinding binding;
    private ApiService apiService;
    private SessionManager sessionManager;
    private int orderId = -1;
    private int cookId = -1;
    private String kitchenName;
    private String paymentMethod, paymentStatus, paymentScreenshotUrl, cookEsewaQrUrl;
    private boolean esewaConfirmed;
    private Review existingReview;

    private static final int PICK_IMAGE_REQUEST = 9001;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        binding = ActivityOrderDetailsCustomerBinding.inflate(getLayoutInflater());
        setContentView(binding.getRoot());

        apiService = RetrofitClient.getInstance(this).getApiService();
        sessionManager = new SessionManager(this);

        orderId = getIntent().getIntExtra("order_id", -1);

        binding.btnBack.setOnClickListener(v -> finish());

        try {
            binding.btnRateReview.setVisibility(android.view.View.GONE);
            binding.btnRateReview.setOnClickListener(v -> openReview());
        } catch (NullPointerException ignored) {}

        try {
            binding.btnTrackOrder.setOnClickListener(v -> {
                Intent intent = new Intent(this, TrackOrderActivity.class);
                intent.putExtra("order_id", orderId);
                startActivity(intent);
            });
        } catch (NullPointerException ignored) {}

        // Wire Upload Payment Screenshot button
        if (binding.btnUploadPayment != null) {
            binding.btnUploadPayment.setOnClickListener(v -> openImagePicker());
        }

        // Payment is manual: the customer opens the real eSewa app (or scans
        // the cook's QR shown below, set up in populateOrder), pays in their
        // own eSewa app, and uploads the screenshot for the cook to verify.
        // No prefilled amount/deeplink — that needs a production eSewa
        // MERCHANT account (merchant.esewa.com.np), which this app doesn't
        // have.
        if (binding.btnPayWithEsewa != null) {
            binding.btnPayWithEsewa.setOnClickListener(v -> openEsewaApp());
        }
        if (binding.ivCookEsewaQr != null) {
            binding.ivCookEsewaQr.setOnClickListener(v -> saveQrToGallery());
        }
        if (binding.btnRequestRefund != null) {
            binding.btnRequestRefund.setOnClickListener(v -> showRequestRefundDialog());
        }

        // Load order details
        if (orderId > 0) {
            loadOrderDetails();
        }
    }

    private void loadOrderDetails() {
        String token = "Bearer " + sessionManager.getToken();
        apiService.getOrderDetails(token, orderId).enqueue(new Callback<OrderResponse>() {
            @Override
            public void onResponse(@NonNull Call<OrderResponse> call, @NonNull Response<OrderResponse> response) {
                if (response.isSuccessful() && response.body() != null && response.body().getOrder() != null) {
                    populateOrder(response.body().getOrder());
                } else {
                    Toast.makeText(OrderDetailsCustomerActivity.this, "Failed to load order", Toast.LENGTH_SHORT).show();
                }
            }

            @Override
            public void onFailure(@NonNull Call<OrderResponse> call, @NonNull Throwable t) {
                Toast.makeText(OrderDetailsCustomerActivity.this, "Network error", Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void populateOrder(Order order) {
        binding.tvOrderId.setText("Order #TC" + order.getId());
        // created_at arrives as UTC ISO ("2026-08-29T05:24:40.000Z") — TimeFormat
        // renders it in the device's zone instead of dumping the raw string.
        binding.tvOrderDate.setText(TimeFormat.relative(order.getCreatedAt()));
        bindStatusChip(order.getStatus());

        binding.tvKitchenName.setText(
                order.getKitchenName() != null && !order.getKitchenName().isEmpty()
                        ? order.getKitchenName()
                        : (order.getCookName() != null ? order.getCookName() : "Kitchen"));

        binding.tvDeliveryAddress.setText(
                order.getDeliveryAddress() != null && !order.getDeliveryAddress().trim().isEmpty()
                        ? order.getDeliveryAddress() : "No delivery address on this order");

        boolean hasNote = order.getSpecialInstructions() != null
                && !order.getSpecialInstructions().trim().isEmpty();
        binding.layoutSpecialInstructions.setVisibility(hasNote ? View.VISIBLE : View.GONE);
        if (hasNote) binding.tvSpecialInstructions.setText(order.getSpecialInstructions().trim());

        binding.tvPaymentMethod.setText(
                "cod".equalsIgnoreCase(order.getPaymentMethod()) ? "Cash on Delivery" : "Online Payment");

        bindItems(order);

        cookId = order.getCookId();
        kitchenName = order.getKitchenName() != null && !order.getKitchenName().isEmpty()
                ? order.getKitchenName() : order.getCookName();

        try {
            // The API permits reviews for either terminal order state. Keep the
            // customer UI aligned so a legacy "completed" order never hides an
            // already-submitted review.
            boolean canReview = "delivered".equals(order.getStatus())
                    || "completed".equals(order.getStatus());
            binding.btnRateReview.setVisibility(canReview ? View.VISIBLE : View.GONE);
            if (canReview) {
                // Do not send a customer straight to a blank form while their
                // existing review is still being checked. A review is unique per
                // order, so this lookup is the source of truth for this button.
                binding.btnRateReview.setEnabled(false);
                binding.btnRateReview.setText("Checking your review…");
                loadExistingReview();
            }
        } catch (NullPointerException ignored) {}

        paymentMethod = order.getPaymentMethod();
        paymentStatus = order.getPaymentStatus();
        paymentScreenshotUrl = order.getPaymentScreenshotUrl();
        esewaConfirmed = order.isEsewaConfirmed();

        // Show/hide payment section based on payment method
        if (binding.layoutPaymentSection != null) {
            boolean isOnline = "online".equals(paymentMethod);
            binding.layoutPaymentSection.setVisibility(isOnline ? android.view.View.VISIBLE : android.view.View.GONE);

            if (isOnline) {
                // Payment status badge
                if (binding.tvPaymentStatusBadge != null) {
                    boolean wasRejected = order.getPaymentRejectedAt() != null;
                    binding.tvPaymentStatusBadge.setText(
                            getPaymentStatusText(paymentStatus, esewaConfirmed, wasRejected));
                    binding.tvPaymentStatusBadge.setBackgroundResource(
                            getPaymentStatusBg(paymentStatus, esewaConfirmed, wasRejected));
                    binding.tvPaymentStatusBadge.setTextColor(getColor(
                            getPaymentStatusTextColor(paymentStatus, esewaConfirmed, wasRejected)));
                }

                // The cook's reason for refusing the last screenshot. Only while
                // it is still the live state — once a new proof is in, the old
                // reason describes an image that has been replaced.
                if (binding.tvPaymentRejectionReason != null) {
                    String reason = order.getPaymentRejectionReason();
                    boolean showReason = "pending".equals(paymentStatus)
                            && reason != null && !reason.trim().isEmpty();
                    binding.tvPaymentRejectionReason.setVisibility(
                            showReason ? android.view.View.VISIBLE : android.view.View.GONE);
                    if (showReason) {
                        binding.tvPaymentRejectionReason.setText(
                                "The cook couldn't verify your last screenshot: \"" + reason.trim()
                                        + "\"\n\nSend the payment again if needed, then upload a new screenshot.");
                    }
                }

                // Show uploaded screenshot — tappable, opens the full-screen viewer.
                if (paymentScreenshotUrl != null && !paymentScreenshotUrl.isEmpty() && binding.layoutPaymentScreenshotContainer != null) {
                    binding.layoutPaymentScreenshotContainer.setVisibility(android.view.View.VISIBLE);
                    Glide.with(this)
                            .load(paymentScreenshotUrl)
                            .placeholder(R.drawable.ic_image_placeholder)
                            .error(R.drawable.ic_image_placeholder)
                            .into(binding.ivPaymentScreenshot);
                    binding.ivPaymentScreenshot.setOnClickListener(v -> {
                        android.content.Intent viewer = new android.content.Intent(
                                this, com.tiffincraft.app.activities.common.MediaViewerActivity.class);
                        viewer.putExtra(com.tiffincraft.app.activities.common.MediaViewerActivity.EXTRA_MEDIA_URL,
                                paymentScreenshotUrl);
                        viewer.putExtra(com.tiffincraft.app.activities.common.MediaViewerActivity.EXTRA_IS_VIDEO, false);
                        startActivity(viewer);
                    });

                    // Remove/replace proof is only accessible when 'paid' (not verified/rejected) and not auto-confirmed
                    boolean canReplace = "paid".equals(paymentStatus) && !esewaConfirmed;
                    binding.btnRemoveProof.setVisibility(canReplace ? android.view.View.VISIBLE : android.view.View.GONE);
                    if (canReplace) {
                        binding.btnRemoveProof.setOnClickListener(v -> confirmRemoveProof());
                    }
                } else if (binding.layoutPaymentScreenshotContainer != null) {
                    binding.layoutPaymentScreenshotContainer.setVisibility(android.view.View.GONE);
                }

                // Upload button visibility: show only when pending (not yet paid/verified/rejected)
                boolean canPay = "pending".equals(paymentStatus);
                if (binding.btnUploadPayment != null) {
                    binding.btnUploadPayment.setVisibility(canPay ? android.view.View.VISIBLE : android.view.View.GONE);
                    binding.btnUploadPayment.setEnabled(canPay);
                }
                if (binding.btnPayWithEsewa != null) {
                    binding.btnPayWithEsewa.setVisibility(canPay ? android.view.View.VISIBLE : android.view.View.GONE);
                }
                // Cook's eSewa QR — shown while payment is still pending so the
                // customer can scan and pay. Hidden if the cook never uploaded one.
                cookEsewaQrUrl = order.getCookEsewaQrUrl();
                boolean showQr = canPay && cookEsewaQrUrl != null && !cookEsewaQrUrl.isEmpty();
                if (binding.ivCookEsewaQr != null) {
                    binding.ivCookEsewaQr.setVisibility(showQr ? android.view.View.VISIBLE : android.view.View.GONE);
                    if (showQr) {
                        Glide.with(this).load(cookEsewaQrUrl)
                                .placeholder(R.drawable.ic_image_placeholder)
                                .error(R.drawable.ic_image_placeholder)
                                .into(binding.ivCookEsewaQr);
                    }
                }
                if (binding.tvScanToPay != null) {
                    binding.tvScanToPay.setVisibility(showQr ? android.view.View.VISIBLE : android.view.View.GONE);
                }
                if (binding.btnRequestRefund != null) {
                    boolean canRefund = "verified".equals(paymentStatus)
                            || ("paid".equals(paymentStatus) && esewaConfirmed);
                    binding.btnRequestRefund.setVisibility(canRefund ? android.view.View.VISIBLE : android.view.View.GONE);
                }
            }
        }
    }

    /**
     * Finds only the signed-in customer's review for the current order. The
     * server scopes /reviews/my to the session user, then this screen scopes it
     * again by order id before deciding whether to create or edit.
     */
    private void loadExistingReview() {
        String token = "Bearer " + sessionManager.getToken();
        apiService.getMyReviews(token).enqueue(new Callback<ReviewResponse>() {
            @Override
            public void onResponse(@NonNull Call<ReviewResponse> call,
                                   @NonNull Response<ReviewResponse> response) {
                existingReview = null;
                if (response.isSuccessful() && response.body() != null
                        && response.body().isSuccess() && response.body().getReviews() != null) {
                    for (Review review : response.body().getReviews()) {
                        if (review.getOrderId() == orderId) {
                            existingReview = review;
                            break;
                        }
                    }
                }
                updateReviewButton();
            }

            @Override
            public void onFailure(@NonNull Call<ReviewResponse> call, @NonNull Throwable t) {
                // Preserve the normal review route on a transient network
                // failure; the server remains the final duplicate-review guard.
                existingReview = null;
                updateReviewButton();
            }
        });
    }

    private void updateReviewButton() {
        if (binding.btnRateReview == null) return;
        binding.btnRateReview.setEnabled(true);
        if (existingReview == null) {
            binding.btnRateReview.setText("Rate & Review");
        } else {
            binding.btnRateReview.setText(String.format(java.util.Locale.getDefault(),
                    "Your review · %.1f ★", (float) existingReview.getRating()));
        }
    }

    private void openReview() {
        Intent intent = new Intent(this, RateReviewActivity.class);
        intent.putExtra(RateReviewActivity.EXTRA_ORDER_ID, orderId);
        intent.putExtra(RateReviewActivity.EXTRA_COOK_ID, cookId);
        intent.putExtra(RateReviewActivity.EXTRA_KITCHEN_NAME, kitchenName);
        if (existingReview != null) {
            // RateReviewActivity has a dedicated edit mode: it renders these
            // saved stars and text instead of an empty rating form.
            intent.putExtra(RateReviewActivity.EXTRA_REVIEW_ID, existingReview.getId());
            intent.putExtra(RateReviewActivity.EXTRA_EXISTING_RATING, existingReview.getRating());
            intent.putExtra(RateReviewActivity.EXTRA_EXISTING_COMMENT, existingReview.getComment());
        }
        startActivity(intent);
    }

    /**
     * Renders the order's real order_items rows.
     *
     * GET /orders/{id} returns an `items` array but no `items_summary` — this screen
     * only read the (always-null) summary and so always showed "No item details
     * available", even on orders with items. The list endpoints are the ones that
     * pre-aggregate a summary, so fall back to it only if items is missing.
     */
    private void bindItems(Order order) {
        LinearLayout container = binding.layoutItemsContainer;
        container.removeAllViews();

        java.util.List<Order.OrderItem> items = order.getItems();
        double subtotal = 0;
        int count = 0;

        if (items != null && !items.isEmpty()) {
            for (Order.OrderItem item : items) {
                int qty = Math.max(item.getQuantity(), 1);
                double lineTotal = item.getPriceAtTime() * qty;
                subtotal += lineTotal;
                count += qty;
                addItemRow(container, item.getMealName(), qty, item.getPriceAtTime(), lineTotal, item.getImageUrl());
            }
        } else if (order.getMealName() != null) {
            // Legacy single-meal orders, where the join flattened one item onto the row.
            int qty = Math.max(order.getQuantity(), 1);
            subtotal = order.getMealPrice() * qty;
            count = qty;
            addItemRow(container, order.getMealName(), qty, order.getMealPrice(), subtotal, order.getMealImage());
        } else if (order.getItemsSummary() != null && !order.getItemsSummary().isEmpty()) {
            TextView summary = new TextView(this);
            summary.setText(order.getItemsSummary());
            summary.setTextColor(getColor(R.color.text_on_light));
            summary.setTextSize(14f);
            container.addView(summary);
            subtotal = order.getTotalAmount();
            count = order.getItemsCount();
        } else {
            TextView empty = new TextView(this);
            empty.setText("Item breakdown unavailable for this order.");
            empty.setTextColor(getColor(R.color.text_subtitle));
            empty.setTextSize(13f);
            container.addView(empty);
            subtotal = order.getTotalAmount();
        }

        binding.tvItemCount.setText(count == 1 ? "1 item" : count + " items");
        binding.tvItemCount.setVisibility(count > 0 ? View.VISIBLE : View.GONE);
        binding.tvSubtotal.setText(CurrencyUtils.formatRupees(subtotal));
        binding.tvTotalAmount.setText(CurrencyUtils.formatRupees(order.getTotalAmount()));

        if (order.isComboOrder()) {
            // A combo has a real item subtotal and a separate fixed bundle
            // price. Showing the difference as "Other charges" makes the
            // discount look like a fee, while repeating "Total paid / Online
            // Payment" adds no useful information on this summary card.
            binding.layoutOtherChargesRow.setVisibility(View.VISIBLE);
            binding.tvOtherChargesLabel.setText("Combo Price");
            binding.tvOtherCharges.setText(CurrencyUtils.formatRupees(order.getTotalAmount()));
            binding.tvOtherCharges.setTextColor(getColor(R.color.green_primary_dark));
            binding.layoutTotalPaidRow.setVisibility(View.GONE);
            binding.tvPaymentMethod.setVisibility(View.GONE);
            return;
        }

        // Delivery fees/discounts (and legacy price drift) make the order total differ
        // from the sum of the lines; show the gap rather than letting the two numbers
        // silently disagree.
        binding.tvOtherChargesLabel.setText("Other charges");
        binding.tvOtherCharges.setTextColor(getColor(R.color.text_on_light));
        binding.layoutTotalPaidRow.setVisibility(View.VISIBLE);
        binding.tvPaymentMethod.setVisibility(View.VISIBLE);
        double other = order.getTotalAmount() - subtotal;
        boolean showOther = Math.abs(other) >= 1;
        binding.layoutOtherChargesRow.setVisibility(showOther ? View.VISIBLE : View.GONE);
        if (showOther) {
            binding.tvOtherCharges.setText((other < 0 ? "− " : "") + CurrencyUtils.formatRupees(Math.abs(other)));
        }
    }

    private void addItemRow(LinearLayout container, String name, int qty,
                            double unitPrice, double lineTotal, String imageUrl) {
        View row = getLayoutInflater().inflate(R.layout.item_order_detail_line, container, false);
        ((TextView) row.findViewById(R.id.tvItemName)).setText(name != null ? name : "Item");
        ((TextView) row.findViewById(R.id.tvItemQtyPrice))
                .setText(qty + " × " + CurrencyUtils.formatRupees(unitPrice));
        ((TextView) row.findViewById(R.id.tvItemLineTotal)).setText(CurrencyUtils.formatRupees(lineTotal));
        ImageUrlHelper.load(row.findViewById(R.id.ivItemImage), imageUrl, R.drawable.ic_image_placeholder);
        container.addView(row);
    }

    /** Same chip vocabulary the order list uses, so the two screens agree. */
    private void bindStatusChip(String status) {
        String s = status != null ? status.toLowerCase(java.util.Locale.US) : "";
        int bgRes, textColor, iconRes;
        String label;
        switch (s) {
            case "pending":
                bgRes = R.drawable.status_chip_new; textColor = 0xFF1565C0;
                iconRes = R.drawable.ic_clock; label = "Waiting for kitchen"; break;
            case "confirmed":
                bgRes = R.drawable.status_chip_delivered; textColor = 0xFF2E7D32;
                iconRes = R.drawable.ic_check_circle; label = "Confirmed"; break;
            case "preparing":
                bgRes = R.drawable.status_chip_preparing; textColor = 0xFFA8660B;
                iconRes = R.drawable.ic_clock; label = "Being Prepared"; break;
            case "ready":
                bgRes = R.drawable.status_chip_out_for_delivery; textColor = 0xFF1565C0;
                iconRes = R.drawable.ic_check_circle; label = "Ready for Pickup"; break;
            case "delivered":
            case "completed":
                bgRes = R.drawable.status_chip_delivered; textColor = 0xFF2E7D32;
                iconRes = R.drawable.ic_check_circle; label = "Delivered"; break;
            case "cancelled":
                bgRes = R.drawable.status_chip_sold_out; textColor = 0xFFC62828;
                iconRes = R.drawable.ic_close; label = "Cancelled"; break;
            default:
                bgRes = R.drawable.status_chip_new; textColor = 0xFF1565C0;
                iconRes = R.drawable.ic_info;
                label = s.isEmpty() ? "Unknown" : Character.toUpperCase(s.charAt(0)) + s.substring(1);
                break;
        }
        TextView chip = binding.tvOrderStatus;
        chip.setBackgroundResource(bgRes);
        chip.setTextColor(textColor);
        chip.setText(label);
        chip.setCompoundDrawablesRelativeWithIntrinsicBounds(iconRes, 0, 0, 0);
        chip.setCompoundDrawableTintList(android.content.res.ColorStateList.valueOf(textColor));
    }

    private static final String ESEWA_PACKAGE = "com.f1soft.esewa";

    /** Opens the real eSewa app (its own launcher entry) so the customer can pay from there. */
    private void openEsewaApp() {
        Intent launch = getPackageManager().getLaunchIntentForPackage(ESEWA_PACKAGE);
        if (launch != null) {
            startActivity(launch);
            return;
        }
        new AlertDialog.Builder(this)
                .setTitle("eSewa App Required")
                .setMessage("Paying with eSewa requires the eSewa app to be installed on this device.")
                .setPositiveButton("Install eSewa", (dialog, which) -> {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + ESEWA_PACKAGE)));
                    } catch (Exception e) {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=" + ESEWA_PACKAGE)));
                    }
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    private static final int REQUEST_STORAGE_PERMISSION = 2002;

    /** Downloads the cook's QR (already on-screen via Glide) and saves it into the gallery. */
    private void saveQrToGallery() {
        if (cookEsewaQrUrl == null || cookEsewaQrUrl.isEmpty()) return;

        if (android.os.Build.VERSION.SDK_INT <= android.os.Build.VERSION_CODES.P
                && androidx.core.content.ContextCompat.checkSelfPermission(this, android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            androidx.core.app.ActivityCompat.requestPermissions(this,
                    new String[]{android.Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQUEST_STORAGE_PERMISSION);
            Toast.makeText(this, "Storage permission needed — tap the QR again after allowing.", Toast.LENGTH_LONG).show();
            return;
        }

        Glide.with(this).asBitmap().load(cookEsewaQrUrl).into(new CustomTarget<Bitmap>() {
            @Override
            public void onResourceReady(@NonNull Bitmap bitmap, @Nullable Transition<? super Bitmap> transition) {
                boolean saved = ImageUtils.saveBitmapToGallery(
                        OrderDetailsCustomerActivity.this, bitmap, "esewa_qr_order_" + orderId);
                Toast.makeText(OrderDetailsCustomerActivity.this,
                        saved ? "QR saved to gallery" : "Could not save QR", Toast.LENGTH_SHORT).show();
            }

            @Override
            public void onLoadCleared(@Nullable android.graphics.drawable.Drawable placeholder) {}

            @Override
            public void onLoadFailed(@Nullable android.graphics.drawable.Drawable errorDrawable) {
                Toast.makeText(OrderDetailsCustomerActivity.this, "Could not load QR", Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void showRequestRefundDialog() {
        View dialogView = getLayoutInflater().inflate(R.layout.dialog_request_refund, null);
        Spinner spinnerReason = dialogView.findViewById(R.id.spinnerRefundReason);
        EditText etNotes = dialogView.findViewById(R.id.etRefundNotes);

        String[] reasonLabels = {"Failed delivery", "Cook made a mistake", "I want to cancel", "Other"};
        String[] reasonValues = {"failed_delivery", "cook_mistake", "customer_cancelled", "other"};
        spinnerReason.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, reasonLabels));

        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("Request a Refund")
                .setView(dialogView)
                .setPositiveButton("Submit", (ignoredDialog, which) -> {
                    String reason = reasonValues[spinnerReason.getSelectedItemPosition()];
                    String notes = etNotes.getText() != null ? etNotes.getText().toString().trim() : null;
                    submitRefundRequest(reason, notes);
                })
                .setNegativeButton("Cancel", null)
                .create();
        dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_NEGATIVE)
                .setTextColor(getColor(R.color.error_red)));
        dialog.show();
    }

    private void submitRefundRequest(String reason, String notes) {
        String token = "Bearer " + sessionManager.getToken();
        JsonObject body = new JsonObject();
        body.addProperty("order_id", orderId);
        body.addProperty("reason", reason);
        if (notes != null && !notes.isEmpty()) {
            body.addProperty("reason_notes", notes);
        }

        apiService.requestRefund(token, body).enqueue(new Callback<RegisterResponse>() {
            @Override
            public void onResponse(@NonNull Call<RegisterResponse> call, @NonNull Response<RegisterResponse> response) {
                if (response.isSuccessful() && response.body() != null && response.body().isSuccess()) {
                    Toast.makeText(OrderDetailsCustomerActivity.this,
                            "Refund request submitted. An admin will review it shortly.", Toast.LENGTH_LONG).show();
                    if (binding.btnRequestRefund != null) {
                        binding.btnRequestRefund.setEnabled(false);
                        binding.btnRequestRefund.setText("Refund Requested");
                    }
                } else {
                    Toast.makeText(OrderDetailsCustomerActivity.this,
                            extractErrorMessage(response.errorBody(), "Failed to submit refund request"),
                            Toast.LENGTH_LONG).show();
                }
            }

            @Override
            public void onFailure(@NonNull Call<RegisterResponse> call, @NonNull Throwable t) {
                Toast.makeText(OrderDetailsCustomerActivity.this, "Network error", Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void openImagePicker() {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.setType("image/*");
        startActivityForResult(intent, PICK_IMAGE_REQUEST);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, @Nullable Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == PICK_IMAGE_REQUEST && resultCode == RESULT_OK && data != null && data.getData() != null) {
            Uri imageUri = data.getData();
            confirmPickedImage(imageUri);
        }
    }

    private void confirmPickedImage(Uri imageUri) {
        PaymentScreenshotConfirmationDialog.show(
                this,
                imageUri,
                () -> uploadImageToCloudinary(imageUri),
                this::openImagePicker);
    }

    private void confirmRemoveProof() {
        new com.google.android.material.dialog.MaterialAlertDialogBuilder(this)
                .setTitle("Upload a different screenshot?")
                .setMessage("The cook hasn't verified this one yet, so you can still replace it. "
                        + "The new screenshot takes the place of the old one.")
                .setPositiveButton("Choose new screenshot", (d, w) -> openImagePicker())
                .setNegativeButton("Keep this one", null)
                .show();
    }

    private void uploadImageToCloudinary(Uri imageUri) {
        try {
            InputStream inputStream = getContentResolver().openInputStream(imageUri);
            if (inputStream == null) {
                Toast.makeText(this, "Failed to read image", Toast.LENGTH_SHORT).show();
                return;
            }

            // Create temp file
            File tempFile = new File(getCacheDir(), "payment_screenshot_" + System.currentTimeMillis() + ".jpg");
            FileOutputStream outputStream = new FileOutputStream(tempFile);
            byte[] buffer = new byte[4096];
            int bytesRead;
            while ((bytesRead = inputStream.read(buffer)) != -1) {
                outputStream.write(buffer, 0, bytesRead);
            }
            outputStream.close();
            inputStream.close();

            // Upload to Cloudinary via the existing document upload endpoint.
            // The backend's fileFilter whitelists exact mimetypes (image/jpeg,
            // image/png, ...) and rejects the literal wildcard "image/*" that
            // was hardcoded here before — resolve the picked file's real type.
            String mimeType = getContentResolver().getType(imageUri);
            if (mimeType == null) mimeType = "image/jpeg";

            String token = "Bearer " + sessionManager.getToken();
            RequestBody requestBody = RequestBody.create(MediaType.parse(mimeType), tempFile);
            // Backend's /upload/document route is configured with multer's
            // uploadSingle('document') — any other field name is rejected with
            // "Unexpected field" (was "image", which always 400'd here).
            MultipartBody.Part part = MultipartBody.Part.createFormData("document", tempFile.getName(), requestBody);

            binding.btnUploadPayment.setEnabled(false);
            binding.btnUploadPayment.setText("Uploading...");
            if (binding.btnRemoveProof != null) binding.btnRemoveProof.setEnabled(false);

            RequestBody purpose = RequestBody.create(MediaType.parse("text/plain"), "order_payment");
            RequestBody referenceId = RequestBody.create(MediaType.parse("text/plain"), String.valueOf(orderId));
            apiService.uploadDocumentCloudinary(token, purpose, referenceId, part).enqueue(new Callback<UploadResponse>() {
                @Override
                public void onResponse(@NonNull Call<UploadResponse> call, @NonNull Response<UploadResponse> response) {
                    binding.btnUploadPayment.setEnabled(true);
                    binding.btnUploadPayment.setText("Upload Payment Screenshot");
                    if (binding.btnRemoveProof != null) binding.btnRemoveProof.setEnabled(true);
                    tempFile.delete();

                    if (response.isSuccessful() && response.body() != null
                            && response.body().getData() != null && response.body().getData().getUrl() != null) {
                        String uploadedUrl = response.body().getData().getUrl();
                        submitPaymentScreenshot(uploadedUrl);
                    } else {
                        Toast.makeText(OrderDetailsCustomerActivity.this,
                                extractErrorMessage(response.errorBody(), "Upload failed"), Toast.LENGTH_LONG).show();
                    }
                }

                @Override
                public void onFailure(@NonNull Call<UploadResponse> call, @NonNull Throwable t) {
                    binding.btnUploadPayment.setEnabled(true);
                    binding.btnUploadPayment.setText("Upload Payment Screenshot");
                    if (binding.btnRemoveProof != null) binding.btnRemoveProof.setEnabled(true);
                    tempFile.delete();
                    Toast.makeText(OrderDetailsCustomerActivity.this, "Upload error: " + t.getMessage(), Toast.LENGTH_SHORT).show();
                }
            });

        } catch (Exception e) {
            Toast.makeText(this, "Error: " + e.getMessage(), Toast.LENGTH_SHORT).show();
        }
    }

    private void submitPaymentScreenshot(String url) {
        String token = "Bearer " + sessionManager.getToken();
        JsonObject body = new JsonObject();
        body.addProperty("payment_screenshot_url", url);

        apiService.uploadPaymentScreenshot(token, orderId, body).enqueue(new Callback<RegisterResponse>() {
            @Override
            public void onResponse(@NonNull Call<RegisterResponse> call, @NonNull Response<RegisterResponse> response) {
                if (response.isSuccessful() && response.body() != null && response.body().isSuccess()) {
                    Toast.makeText(OrderDetailsCustomerActivity.this, "Payment screenshot submitted! Waiting for cook verification.", Toast.LENGTH_LONG).show();
                    // Refresh to show updated status
                    loadOrderDetails();
                } else {
                    Toast.makeText(OrderDetailsCustomerActivity.this,
                            extractErrorMessage(response.errorBody(), "Failed to submit payment screenshot"),
                            Toast.LENGTH_LONG).show();
                }
            }

            @Override
            public void onFailure(@NonNull Call<RegisterResponse> call, @NonNull Throwable t) {
                Toast.makeText(OrderDetailsCustomerActivity.this, "Network error", Toast.LENGTH_SHORT).show();
            }
        });
    }

    // Retrofit leaves response.body() null on non-2xx responses — the real
    // reason (e.g. "Invalid file type...") lives in errorBody() and was
    // previously discarded in favor of generic toasts.
    private String extractErrorMessage(okhttp3.ResponseBody errorBody, String fallback) {
        if (errorBody != null) {
            try {
                JSONObject json = new JSONObject(errorBody.string());
                if (json.has("message")) {
                    return json.getString("message");
                }
            } catch (Exception ignored) {}
        }
        return fallback;
    }

    // ── Payment status helpers ────────────────────────────
    // "paid" is reached by two different paths: an eSewa auto-confirmation
    // (esewaConfirmed=true, nothing left to do) or the manual screenshot flow
    // (still awaiting the cook's verification) — the label must say which.
    private String getPaymentStatusText(String status, boolean esewaConfirmed, boolean wasRejected) {
        if (status == null) return "Pending";
        switch (status) {
            case "verified": return "✅ Payment Verified";
            case "paid": return esewaConfirmed ? "✅ Paid via eSewa" : "⏳ Awaiting Verification";
            // 'pending' after a rejection is a different situation from never
            // having paid: the customer has to act on the cook's reason.
            case "pending": return wasRejected ? "❌ Not Verified — Upload Again" : "⏳ Payment Pending";
            case "refunded": return "🔄 Refunded";
            default: return status;
        }
    }

    private int getPaymentStatusBg(String status, boolean esewaConfirmed, boolean wasRejected) {
        if (status == null) return R.drawable.status_chip_pending;
        switch (status) {
            case "verified": return R.drawable.status_chip_delivered;
            case "paid": return esewaConfirmed ? R.drawable.status_chip_delivered : R.drawable.status_chip_preparing;
            case "pending": return wasRejected ? R.drawable.status_chip_sold_out : R.drawable.status_chip_pending;
            default: return R.drawable.status_chip_pending;
        }
    }

    private int getPaymentStatusTextColor(String status, boolean esewaConfirmed, boolean wasRejected) {
        if (status == null) return R.color.status_pending_text;
        switch (status) {
            case "verified": return R.color.status_delivered_text;
            case "paid": return esewaConfirmed ? R.color.status_delivered_text : R.color.status_preparing_text;
            case "pending": return wasRejected ? R.color.sub_error : R.color.status_pending_text;
            default: return R.color.status_pending_text;
        }
    }
}
