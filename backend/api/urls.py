from django.urls import path
from .views import (
    ClassListCreateView,
    ClassDetailView,
    StudentListCreateView,
    StudentDetailView,
    StudentImportCSVView,
    TemplateListCreateView,
    TemplateSyncView,
    TemplateDetailView,
    CampaignListCreateView,
    CampaignDetailView,
    CampaignRetryView,
    CampaignBulkDeleteView,
    MessageLogListView,
    MessageLogDetailView,
    MessageLogBulkDeleteView,
    MessageLogExportView,
    TestMessageView,
    WhatsAppWebhookView,
    ConversationListView,
    ConversationDetailView,
    ConversationMarkReadView,
    ConversationSendMessageView,
    EmbeddedSignupConfigView,
    EmbeddedSignupExchangeTokenView,
    MediaUploadView,
    WhatsAppMediaProxyView,
    AuthLoginView,
    AuthVerify2FAView,
    AuthResend2FAView,
    AuthMeView,
    AuthLogoutView,
    ComplaintFeedbackListView,
    ComplaintFeedbackDetailView,
    ComplaintFeedbackStatsView,
    BotUserProfileListView,
    DashboardStatsView,
)

urlpatterns = [
    # Authentication API (Hardcoded Login from .env + Optional Email 2FA)
    path("api/auth/login", AuthLoginView.as_view(), name="auth-login"),
    path("api/auth/login/", AuthLoginView.as_view(), name="auth-login-slash"),
    path("api/auth/verify-2fa", AuthVerify2FAView.as_view(), name="auth-verify-2fa"),
    path("api/auth/verify-2fa/", AuthVerify2FAView.as_view(), name="auth-verify-2fa-slash"),
    path("api/auth/resend-2fa", AuthResend2FAView.as_view(), name="auth-resend-2fa"),
    path("api/auth/resend-2fa/", AuthResend2FAView.as_view(), name="auth-resend-2fa-slash"),
    path("api/auth/me", AuthMeView.as_view(), name="auth-me"),
    path("api/auth/me/", AuthMeView.as_view(), name="auth-me-slash"),
    path("api/auth/logout", AuthLogoutView.as_view(), name="auth-logout"),
    path("api/auth/logout/", AuthLogoutView.as_view(), name="auth-logout-slash"),
    # Classes API
    path("api/classes", ClassListCreateView.as_view(), name="class-list-create"),
    path("api/classes/", ClassListCreateView.as_view(), name="class-list-create-slash"),
    path("api/classes/<int:pk>", ClassDetailView.as_view(), name="class-detail"),
    path("api/classes/<int:pk>/", ClassDetailView.as_view(), name="class-detail-slash"),

    # Students API
    path("api/students", StudentListCreateView.as_view(), name="student-list-create"),
    path("api/students/", StudentListCreateView.as_view(), name="student-list-create-slash"),
    path("api/students/import-csv", StudentImportCSVView.as_view(), name="student-import-csv"),
    path("api/students/import-csv/", StudentImportCSVView.as_view(), name="student-import-csv-slash"),
    path("api/students/<int:pk>", StudentDetailView.as_view(), name="student-detail"),
    path("api/students/<int:pk>/", StudentDetailView.as_view(), name="student-detail-slash"),

    # Templates API
    path("api/templates", TemplateListCreateView.as_view(), name="template-list-create"),
    path("api/templates/", TemplateListCreateView.as_view(), name="template-list-create-slash"),
    path("api/templates/sync", TemplateSyncView.as_view(), name="template-sync"),
    path("api/templates/sync/", TemplateSyncView.as_view(), name="template-sync-slash"),
    path("api/templates/<int:pk>", TemplateDetailView.as_view(), name="template-detail"),
    path("api/templates/<int:pk>/", TemplateDetailView.as_view(), name="template-detail-slash"),

    # Media Upload API
    path("api/media/upload", MediaUploadView.as_view(), name="media-upload"),
    path("api/media/upload/", MediaUploadView.as_view(), name="media-upload-slash"),
    path("api/media/whatsapp/<str:media_id>", WhatsAppMediaProxyView.as_view(), name="whatsapp-media-proxy"),
    path("api/media/whatsapp/<str:media_id>/", WhatsAppMediaProxyView.as_view(), name="whatsapp-media-proxy-slash"),

    # Campaigns API
    path("api/campaigns", CampaignListCreateView.as_view(), name="campaign-list-create"),
    path("api/campaigns/", CampaignListCreateView.as_view(), name="campaign-list-create-slash"),
    path("api/campaigns/bulk-delete", CampaignBulkDeleteView.as_view(), name="campaign-bulk-delete"),
    path("api/campaigns/bulk-delete/", CampaignBulkDeleteView.as_view(), name="campaign-bulk-delete-slash"),
    path("api/campaigns/<int:pk>", CampaignDetailView.as_view(), name="campaign-detail"),
    path("api/campaigns/<int:pk>/", CampaignDetailView.as_view(), name="campaign-detail-slash"),
    path("api/campaigns/<int:pk>/retry-failed", CampaignRetryView.as_view(), name="campaign-retry"),
    path("api/campaigns/<int:pk>/retry-failed/", CampaignRetryView.as_view(), name="campaign-retry-slash"),

    # Message Logs API
    path("api/message-logs/export", MessageLogExportView.as_view(), name="log-export"),
    path("api/message-logs/export/", MessageLogExportView.as_view(), name="log-export-slash"),
    path("api/message-logs", MessageLogListView.as_view(), name="log-list"),
    path("api/message-logs/", MessageLogListView.as_view(), name="log-list-slash"),
    path("api/message-logs/bulk-delete", MessageLogBulkDeleteView.as_view(), name="log-bulk-delete"),
    path("api/message-logs/bulk-delete/", MessageLogBulkDeleteView.as_view(), name="log-bulk-delete-slash"),
    path("api/message-logs/<int:pk>", MessageLogDetailView.as_view(), name="log-detail"),
    path("api/message-logs/<int:pk>/", MessageLogDetailView.as_view(), name="log-detail-slash"),

    # Conversations API
    path("api/conversations/send-message", ConversationSendMessageView.as_view(), name="conversation-send"),
    path("api/conversations/send-message/", ConversationSendMessageView.as_view(), name="conversation-send-slash"),
    path("api/conversations/<str:identifier>/read", ConversationMarkReadView.as_view(), name="conversation-mark-read"),
    path("api/conversations/<str:identifier>/read/", ConversationMarkReadView.as_view(), name="conversation-mark-read-slash"),
    path("api/conversations/<str:identifier>", ConversationDetailView.as_view(), name="conversation-detail"),
    path("api/conversations/<str:identifier>/", ConversationDetailView.as_view(), name="conversation-detail-slash"),
    path("api/conversations", ConversationListView.as_view(), name="conversation-list"),
    path("api/conversations/", ConversationListView.as_view(), name="conversation-list-slash"),

    # Test Message API
    path("api/messages/test", TestMessageView.as_view(), name="message-test"),
    path("api/messages/test/", TestMessageView.as_view(), name="message-test-slash"),

    # Webhooks (Supports both /webhooks/whatsapp and /api/webhooks/whatsapp)
    path("webhooks/whatsapp", WhatsAppWebhookView.as_view(), name="webhook-direct"),
    path("webhooks/whatsapp/", WhatsAppWebhookView.as_view(), name="webhook-direct-slash"),
    path("api/webhooks/whatsapp", WhatsAppWebhookView.as_view(), name="webhook-api"),
    path("api/webhooks/whatsapp/", WhatsAppWebhookView.as_view(), name="webhook-api-slash"),

    # Embedded Signup OAuth
    path("api/whatsapp/embedded-signup/config", EmbeddedSignupConfigView.as_view(), name="embedded-config"),
    path("api/whatsapp/embedded-signup/config/", EmbeddedSignupConfigView.as_view(), name="embedded-config-slash"),
    path("api/whatsapp/embedded-signup/exchange-token", EmbeddedSignupExchangeTokenView.as_view(), name="embedded-exchange"),
    path("api/whatsapp/embedded-signup/exchange-token/", EmbeddedSignupExchangeTokenView.as_view(), name="embedded-exchange-slash"),

    # Complaints & Feedback API
    path("api/complaints-feedback", ComplaintFeedbackListView.as_view(), name="complaints-feedback-list"),
    path("api/complaints-feedback/", ComplaintFeedbackListView.as_view(), name="complaints-feedback-list-slash"),
    path("api/complaints-feedback/stats", ComplaintFeedbackStatsView.as_view(), name="complaints-feedback-stats"),
    path("api/complaints-feedback/stats/", ComplaintFeedbackStatsView.as_view(), name="complaints-feedback-stats-slash"),
    path("api/complaints-feedback/<int:pk>", ComplaintFeedbackDetailView.as_view(), name="complaints-feedback-detail"),
    path("api/complaints-feedback/<int:pk>/", ComplaintFeedbackDetailView.as_view(), name="complaints-feedback-detail-slash"),

    # Bot Profiles API
    path("api/bot/profiles", BotUserProfileListView.as_view(), name="bot-profiles-list"),
    path("api/bot/profiles/", BotUserProfileListView.as_view(), name="bot-profiles-list-slash"),

    # Dashboard Stats API
    path("api/dashboard/stats", DashboardStatsView.as_view(), name="dashboard-stats"),
    path("api/dashboard/stats/", DashboardStatsView.as_view(), name="dashboard-stats-slash"),
]
