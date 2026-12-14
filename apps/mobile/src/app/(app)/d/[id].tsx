import { errorMessage, type PlainDraft } from "@kitty/core";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { ActivityIndicator, Text } from "react-native";
import { useAi } from "../../../ai";
import { BandPage } from "../../../components/BandPage";
import { PlainEntry } from "../../../components/PlainEntry";
import { Card } from "../../../components/Screen";
import { useSky } from "../../../groups/colour";
import { useGoBack } from "../../../hooks/useGoBack";
import { font, makeStyles, useColors } from "../../../theme";

/** Draft ids are random URL-safe text (see the ai service's drafts.py). */
const DRAFT_ID = /^[A-Za-z0-9_-]{16,64}$/;

type State = { status: "loading" } | { status: "ready"; draft: PlainDraft } | { status: "error"; code: string };

/**
 * The link an AI assistant (ChatGPT, Claude: MCP) gives with a draft it prepared (https://…/d/<id>), opened in the
 * app. Kitty shows its usual card, filled in; nothing is saved or sent until the person taps Save or Send here.
 */
export default function DraftLink() {
  const styles = useStyles();
  const c = useColors();
  const sky = useSky();
  const goBack = useGoBack("/home");
  const { id } = useLocalSearchParams<{ id: string }>();
  const ai = useAi();
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    if (!DRAFT_ID.test(id ?? "")) return setState({ status: "error", code: "not_found" });
    let live = true;
    void ai.draft(id!).then((r) => {
      if (!live) return;
      setState(r.draft ? { status: "ready", draft: r.draft } : { status: "error", code: r.error ?? "unexpected" });
    });
    return () => {
      live = false;
    };
  }, [ai, id]);

  return (
    <BandPage
      band={sky.band}
      title="Check and save"
      onBack={goBack}
      big={state.status === "ready" && <Text style={styles.note}>Your AI assistant filled this in. Nothing is saved until you tap Save.</Text>}
    >
      {state.status === "loading" && <ActivityIndicator color={c.brand600} />}
      {state.status === "error" && (
        <Card>
          <Text style={styles.body}>{errorMessage(state.code)}</Text>
        </Card>
      )}
      {state.status === "ready" && <PlainEntry groupId={state.draft.groupId ?? undefined} initial={{ draft: state.draft, draftId: id! }} />}
    </BandPage>
  );
}

const useStyles = makeStyles((c) => ({
  body: { fontSize: font.base, color: c.text },
  note: { fontSize: font.base, color: c.muted },
}));
