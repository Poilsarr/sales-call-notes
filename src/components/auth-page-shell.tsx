import type { ComponentProps } from "react";
import type { SignIn } from "@clerk/nextjs";

export const CLERK_AUTH_APPEARANCE: NonNullable<ComponentProps<typeof SignIn>["appearance"]> = {
  layout: {
    socialButtonsPlacement: "top",
    socialButtonsVariant: "blockButton",
  },
  elements: {
    rootBox: "w-full",
    card: "shadow-none bg-white rounded-2xl border border-gray-200 p-6",
    headerTitle: "hidden",
    headerSubtitle: "hidden",
    socialButtonsBlockButton:
      "bg-white border border-gray-200 hover:bg-gray-50 text-gray-900 text-[13px] font-medium rounded-full h-10",
    socialButtonsBlockButtonText: "text-gray-900 font-medium",
    dividerLine: "bg-gray-200",
    dividerText: "text-gray-600 text-[11px]",
    formFieldLabel: "text-gray-700 text-[12px] font-medium",
    formFieldInput:
      "bg-white border border-gray-200 rounded-xl text-[13px] text-gray-900 h-10 px-4 focus:border-[#F26522] focus:ring-1 focus:ring-[#F26522]",
    formButtonPrimary:
      "bg-[#F26522] hover:bg-[#e05a1a] text-white rounded-full text-[13px] font-medium h-10",
    footerActionLink: "text-[#F26522] hover:text-[#e05a1a] text-[12px]",
    footerActionText: "text-gray-600 text-[12px]",
    identityPreviewText: "text-gray-700 text-[12px]",
    identityPreviewEditButton: "text-[#F26522] text-[12px]",
  },
};
