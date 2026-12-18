import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback } from "react";
import { Text, View } from "react-native";
import { BandPage } from "../../../components/BandPage";
import { Button } from "../../../components/Button";
import { ErrorBanner } from "../../../components/ErrorBanner";
import { LoadState } from "../../../components/Screen";
import { useSky } from "../../../groups/colour";
import { useAction } from "../../../hooks/useAction";
import { useGoBack } from "../../../hooks/useGoBack";
import { useLoad } from "../../../hooks/useLoad";
import { Envelope } from "../../../invites/Envelope";
import { useLedger } from "../../../ledger";
import { font, light, makeStyles, SNUG, space } from "../../../theme";

/**
 * Opened from an invite link (kitty://invite/<token> or the https link). Signed-out visitors sign in first. The group's
 * name comes out of the envelope on a letter; a link that no longer works leaves it closed and says why.
 */
export default function InviteScreen() {
  const styles = useStyles();
  const sky = useSky();
  const goBack = useGoBack("/groups");
  const { token } = useLocalSearchParams<{ token: string }>();
  const ledger = useLedger();
  const router = useRouter();
  const path = { params: { path: { token } } };
  const invite = useLoad(() => ledger.GET("/invites/{token}", path), [ledger, token]);
  const accept = useAction(useCallback((key: string) => ledger.POST("/invites/{token}/accept", { ...path, headers: { "Idempotency-Key": key } }), [ledger, token]));

  async function onJoin() {
    const r = await accept.run();
    if (r.ok && r.data) router.replace(`/groups/${r.data.id}`);
  }

  const i = invite.data;
  return (
    <BandPage
      band={sky.band}
      title="Invite"
      onBack={goBack}
      filled
      footer={
        i && (
          <>
            <Text style={styles.body}>Members can see the full shared history, including earlier purchases and contributions. Personal bills and income stay private.</Text>
            <ErrorBanner message={accept.error} />
            <Button title="Join group" busy={accept.busy} onPress={() => void onJoin()} />
          </>
        )
      }
    >
      <View style={styles.envelope}>
        <Envelope
          letter={
            i && (
              <>
                <Text style={styles.small} maxFontSizeMultiplier={SNUG}>
                  You're invited to
                </Text>
                <Text style={styles.group} numberOfLines={2} maxFontSizeMultiplier={SNUG}>
                  {i.groupName}
                </Text>
              </>
            )
          }
        />
      </View>
      <LoadState state={invite}>
        {({ placeholderName }) =>
          placeholderName && (
            <Text style={styles.body}>
              You'll take over the spot named <Text style={styles.strong}>{placeholderName}</Text>, with everything already recorded for them.
            </Text>
          )
        }
      </LoadState>
    </BandPage>
  );
}

const useStyles = makeStyles((c) => ({
  envelope: { minHeight: 330, alignItems: "center", justifyContent: "center" },
  small: { fontSize: font.sm, color: light.muted }, // the letter is light in dark mode too
  group: { fontSize: 27, lineHeight: 32, fontWeight: "700", color: light.text, textAlign: "center", marginTop: space.xs },
  body: { fontSize: font.base, color: c.muted, textAlign: "center", paddingHorizontal: space.sm },
  strong: { fontWeight: "600", color: c.text },
}));
