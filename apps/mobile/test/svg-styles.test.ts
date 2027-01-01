import { inlineStyles } from "react-native-svg/css";
import { parse } from "react-native-svg";

// Exercise css-select with react-native-svg's adapter after the css-what major version override.
test("SVG styles apply only to paths matched by the selector", () => {
  const svg = parse(
    '<svg><style>path.coin { fill: red }</style><path class="coin" d="M0 0h2"/><path fill="blue" d="M0 1h2"/></svg>',
    inlineStyles,
  );
  expect(svg?.children[1]).toMatchObject({ props: { style: { fill: "red" } } });
  expect(svg?.children[2]).toMatchObject({ props: { fill: "blue" } });
  expect(svg?.children[2]).not.toHaveProperty("props.style.fill");
});
