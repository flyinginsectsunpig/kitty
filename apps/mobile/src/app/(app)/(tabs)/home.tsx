import { Text } from "react-native";
import { Screen } from "../../../components/Screen";
import { greeting } from "../../../home/greeting";
import { useLoad } from "../../../hooks/useLoad";
import { useLedger } from "../../../ledger";
import { font, makeStyles } from "../../../theme";

/** Home: the greeting for now; the coin and the rest arrive with the home screen task. */
export default function HomeScreen() {
  const styles = useStyles();
  const ledger = useLedger();
  const me = useLoad(() => ledger.GET("/me"), [ledger]);
  return <Screen>{me.data && <Text style={styles.greeting}>{greeting(new Date(), me.data.displayName)}</Text>}</Screen>;
}

const useStyles = makeStyles((c) => ({
  greeting: { fontSize: font.xl, fontWeight: "700", color: c.text },
}));
