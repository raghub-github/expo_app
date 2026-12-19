// @ts-nocheck — pending strict-mode cleanup; tracked in follow-up issue.
import React, { useMemo } from "react";
import {
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
  Linking,
  Alert,
  Platform,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { router } from "expo-router";
import { SupportScreenHeader } from "@/src/components/support/SupportScreenHeader";
import { useRiderProfile } from "@/src/hooks/useRiderProfile";
import { useSessionStore } from "@/src/stores/sessionStore";
import {
  buildTeamLeaderWhatsAppMessage,
  resolveRiderIdentityForSupport,
  toWhatsAppPhone,
} from "@/src/lib/team-leader-support";
import { colors, RIDER_AUTH_BG } from "@/src/theme";

const TEAL = colors.primary[600];
const TEAL_DARK = "#0F766E";
const SCREEN_BG = RIDER_AUTH_BG;
const CARD_RADIUS = 22;
const CARD_BORDER = "#CBD5E1";

const CARD_SHELL = Platform.select({
  ios: {
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 12,
  },
  android: { elevation: 4 },
  default: {},
});

type IonName = ComponentProps<typeof Ionicons>["name"];

type ActionCardProps = {
  icon: IonName;
  iconBg: string;
  iconColor: string;
  title: string;
  subtitle: string;
  meta?: string;
  onPress: () => void;
};

/** Standalone action card — avoids stretched rows inside a shared parent (previous layout bug). */
function ActionCard({
  icon,
  iconBg,
  iconColor,
  title,
  subtitle,
  meta,
  onPress,
}: ActionCardProps) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.actionCardOuter, pressed && styles.actionCardPressed]}
      accessibilityRole="button"
    >
      <View style={[styles.actionCardInner, CARD_SHELL]}>
        <View style={[styles.actionIconWrap, { backgroundColor: iconBg }]}>
          <Ionicons name={icon} size={22} color={iconColor} />
        </View>
        <View style={styles.actionCopy}>
          <Text style={styles.actionTitle} numberOfLines={1}>
            {title}
          </Text>
          <Text style={styles.actionSubtitle} numberOfLines={2}>
            {subtitle}
          </Text>
          {meta ? (
            <Text style={styles.actionMeta} numberOfLines={1}>
              {meta}
            </Text>
          ) : null}
        </View>
        <View style={styles.actionChevron}>
          <Ionicons name="chevron-forward" size={18} color="#94A3B8" />
        </View>
      </View>
    </Pressable>
  );
}

export function TeamLeaderScreen() {
  const { t } = useTranslation();
  const session = useSessionStore((s) => s.session);
  const { data: profile, isLoading } = useRiderProfile();

  const leader = profile?.teamLeader ?? null;
  const leaderPhone = leader?.mobile?.trim() || "";
  const waPhone = toWhatsAppPhone(leaderPhone);

  const { name: riderName, riderId: riderIdLabel } = useMemo(
    () => resolveRiderIdentityForSupport(profile, session?.riderId),
    [profile, session?.riderId],
  );

  const dial = () => {
    if (!leaderPhone) {
      Alert.alert(t("profile.teamLeader.noPhone", "Phone number not available"));
      return;
    }
    Linking.openURL(`tel:${leaderPhone}`).catch(() => {
      Alert.alert(t("profile.teamLeader.callFailed", "Could not open phone dialer"));
    });
  };

  const whatsapp = () => {
    if (!waPhone) {
      Alert.alert(t("profile.teamLeader.noPhone", "Phone number not available"));
      return;
    }
    const msg = encodeURIComponent(
      buildTeamLeaderWhatsAppMessage({ riderName, riderId: riderIdLabel }),
    );
    Linking.openURL(`https://wa.me/${waPhone}?text=${msg}`).catch(() => {
      Alert.alert(t("profile.teamLeader.waFailed", "Could not open WhatsApp"));
    });
  };

  return (
    <SafeAreaView style={styles.root} edges={["top", "bottom"]}>
      <SupportScreenHeader
        variant="premium"
        title={t("profile.teamLeader.title", "Team Leader")}
        subtitle={t(
          "profile.teamLeader.subtitle",
          "Talk to the area manager assigned to you",
        )}
      />

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {isLoading && !profile ? (
          <View style={[styles.heroCard, CARD_SHELL]}>
            <Text style={styles.heroBody}>
              {t("common.loading", "Loading…")}
            </Text>
          </View>
        ) : !leader ? (
          <View style={styles.emptyCard}>
            <View style={styles.emptyBadge}>
              <View style={styles.emptyBadgeDot} />
              <Text style={styles.emptyBadgeText}>
                {t("profile.teamLeader.noneBadge", "Waiting for assignment")}
              </Text>
            </View>

            <View style={styles.emptyAvatarRing}>
              <View style={styles.heroAvatarWrap}>
                <Ionicons name="person-outline" size={32} color={TEAL} />
              </View>
            </View>

            <Text style={styles.heroTitle}>
              {t("profile.teamLeader.noneTitle", "No team leader yet")}
            </Text>
            <Text style={styles.emptyBody}>
              {t(
                "profile.teamLeader.noneBody",
                "An area manager has not been assigned to you. Once they are assigned, you can call or WhatsApp them from here.",
              )}
            </Text>

            <View style={styles.emptyDivider} />

            <View style={styles.emptyRow}>
              <View style={[styles.emptyRowIcon, { backgroundColor: "#DBEAFE" }]}>
                <Ionicons name="call" size={18} color="#1D4ED8" />
              </View>
              <View style={styles.emptyRowCopy}>
                <Text style={styles.emptyRowTitle}>
                  {t("profile.teamLeader.callLeader", "Call team leader")}
                </Text>
                <Text style={styles.emptyRowSub}>
                  {t("profile.teamLeader.noneAfter", "Unlocks after a team leader is assigned")}
                </Text>
              </View>
              <Ionicons name="lock-closed" size={16} color="#94A3B8" />
            </View>

            <View style={styles.emptyRow}>
              <View style={[styles.emptyRowIcon, { backgroundColor: "#DCFCE7" }]}>
                <Ionicons name="logo-whatsapp" size={18} color="#15803D" />
              </View>
              <View style={styles.emptyRowCopy}>
                <Text style={styles.emptyRowTitle}>
                  {t("profile.teamLeader.whatsappLeader", "WhatsApp team leader")}
                </Text>
                <Text style={styles.emptyRowSub}>
                  {t("profile.teamLeader.noneAfter", "Unlocks after a team leader is assigned")}
                </Text>
              </View>
              <Ionicons name="lock-closed" size={16} color="#94A3B8" />
            </View>
          </View>
        ) : (
          <>
            <View style={[styles.heroCard, CARD_SHELL]}>
              <View style={styles.heroAvatarWrap}>
                <Ionicons name="person" size={34} color={TEAL} />
              </View>
              <Text style={styles.heroTitle}>{leader.name}</Text>
              <Text style={styles.heroBody}>
                {t("profile.teamLeader.yourLeader", "Your area manager")}
                {leader.city ? ` · ${leader.city}` : ""}
              </Text>
            </View>

            <Text style={styles.sectionLabel}>
              {t("profile.teamLeader.contactOptions", "Contact options")}
            </Text>

            <View style={styles.actionList}>
              <ActionCard
                icon="call"
                iconBg="#DBEAFE"
                iconColor="#1D4ED8"
                title={t("profile.teamLeader.callLeader", "Call team leader")}
                subtitle={
                  leaderPhone ||
                  t("profile.teamLeader.noPhone", "Phone number not available")
                }
                onPress={dial}
              />
              <ActionCard
                icon="logo-whatsapp"
                iconBg="#DCFCE7"
                iconColor="#15803D"
                title={t("profile.teamLeader.whatsappLeader", "WhatsApp team leader")}
                subtitle={
                  waPhone
                    ? t("profile.teamLeader.whatsappLeaderSub", "Message {{name}} on WhatsApp", {
                        name: leader.name,
                      })
                    : t("profile.teamLeader.noPhoneHint", "This team leader does not have a phone number on file yet.")
                }
                onPress={whatsapp}
              />
              <ActionCard
                icon="ticket-outline"
                iconBg="#EDE9FE"
                iconColor="#7C3AED"
                title={t("profile.teamLeader.raiseTicketTitle", "Raise a ticket")}
                subtitle={t(
                  "profile.teamLeader.raiseTicketSub",
                  "Track and manage your support requests in the app",
                )}
                onPress={() => router.push("/raise-ticket")}
              />
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: SCREEN_BG,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 28,
  },
  heroCard: {
    alignSelf: "stretch",
    width: "100%",
    backgroundColor: "#FFFFFF",
    borderRadius: CARD_RADIUS,
    borderWidth: 1.5,
    borderColor: CARD_BORDER,
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 22,
    alignItems: "center",
    marginBottom: 20,
  },
  emptyCard: {
    alignSelf: "stretch",
    width: "100%",
    backgroundColor: "#FFFFFF",
    borderRadius: CARD_RADIUS,
    borderWidth: 1.5,
    borderColor: CARD_BORDER,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 14,
    alignItems: "center",
    marginTop: 14,
  },
  emptyBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: "#E2E8F0",
    marginBottom: 14,
  },
  emptyBadgeDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: "#F59E0B",
  },
  emptyBadgeText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#475569",
  },
  emptyAvatarRing: {
    width: 84,
    height: 84,
    borderRadius: 42,
    backgroundColor: "#F0FDFA",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  emptyBody: {
    marginTop: 8,
    fontSize: 14,
    fontWeight: "400",
    color: "#64748B",
    textAlign: "center",
    lineHeight: 21,
    alignSelf: "stretch",
  },
  emptyDivider: {
    alignSelf: "stretch",
    height: 1,
    backgroundColor: "#E2E8F0",
    marginTop: 16,
    marginBottom: 8,
  },
  emptyRow: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
  },
  emptyRowIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyRowCopy: {
    flex: 1,
    minWidth: 0,
  },
  emptyRowTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: "#0F172A",
  },
  emptyRowSub: {
    marginTop: 2,
    fontSize: 12,
    fontWeight: "500",
    color: "#94A3B8",
  },
  availabilityPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    marginBottom: 16,
  },
  availabilityOn: {
    backgroundColor: "#ECFDF5",
    borderWidth: 1,
    borderColor: "#A7F3D0",
  },
  availabilityOff: {
    backgroundColor: "#FFFBEB",
    borderWidth: 1,
    borderColor: "#FDE68A",
  },
  availabilityDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  dotOn: { backgroundColor: "#22C55E" },
  dotOff: { backgroundColor: "#F59E0B" },
  availabilityText: {
    fontSize: 12,
    fontWeight: "700",
  },
  availabilityTextOn: { color: "#047857" },
  availabilityTextOff: { color: "#B45309" },
  heroAvatarWrap: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: "#F0FDFA",
    borderWidth: 2,
    borderColor: "#99F6E4",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  heroTitle: {
    fontSize: 20,
    fontWeight: "800",
    color: "#0F172A",
    textAlign: "center",
    letterSpacing: -0.3,
  },
  heroBody: {
    marginTop: 10,
    fontSize: 14,
    fontWeight: "400",
    color: "#64748B",
    textAlign: "center",
    lineHeight: 21,
    alignSelf: "stretch",
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: "#64748B",
    letterSpacing: 0.8,
    textTransform: "uppercase",
    marginBottom: 10,
    marginLeft: 2,
  },
  actionList: {
    alignSelf: "stretch",
    width: "100%",
    gap: 12,
    marginBottom: 16,
  },
  actionCardOuter: {
    alignSelf: "stretch",
    width: "100%",
  },
  actionCardPressed: {
    opacity: 0.92,
  },
  actionCardInner: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "stretch",
    width: "100%",
    backgroundColor: "#FFFFFF",
    borderRadius: CARD_RADIUS,
    borderWidth: 1.5,
    borderColor: CARD_BORDER,
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 12,
  },
  actionIconWrap: {
    width: 48,
    height: 48,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  actionCopy: {
    flex: 1,
    minWidth: 0,
    justifyContent: "center",
  },
  actionTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: "#0F172A",
    lineHeight: 22,
  },
  actionSubtitle: {
    marginTop: 2,
    fontSize: 13,
    fontWeight: "500",
    color: "#475569",
    lineHeight: 18,
  },
  actionMeta: {
    marginTop: 4,
    fontSize: 12,
    fontWeight: "600",
    color: TEAL_DARK,
  },
  actionChevron: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#F1F5F9",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  hoursCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    alignSelf: "stretch",
    width: "100%",
    backgroundColor: "#FFFFFF",
    borderRadius: 20,
    borderWidth: 1.5,
    borderColor: CARD_BORDER,
    paddingHorizontal: 16,
    paddingVertical: 16,
    gap: 12,
  },
  hoursIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: "#F0FDFA",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  hoursCopy: {
    flex: 1,
    minWidth: 0,
  },
  hoursLabel: {
    fontSize: 15,
    fontWeight: "800",
    color: "#0F172A",
  },
  hoursValue: {
    marginTop: 4,
    fontSize: 13,
    fontWeight: "600",
    color: "#64748B",
  },
  hoursRange: {
    marginTop: 2,
    fontSize: 15,
    fontWeight: "700",
    color: TEAL_DARK,
  },
});
