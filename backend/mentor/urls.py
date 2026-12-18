from django.urls import path
from .views import MentorPaymentListCreateView, MentorNamesListView

urlpatterns = [
    path("payments", MentorPaymentListCreateView.as_view(), name="mentor-payments"),
    path("payments/", MentorPaymentListCreateView.as_view(), name="mentor-payments-slash"),
    path("names", MentorNamesListView.as_view(), name="mentor-names"),
    path("names/", MentorNamesListView.as_view(), name="mentor-names-slash"),
]
