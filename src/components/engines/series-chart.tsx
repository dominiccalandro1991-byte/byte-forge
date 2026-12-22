import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceDot,
} from "recharts";

export interface SeriesData {
  values: number[];
  flagged: number[];
  label: string;
}

export default function SeriesChart({ series }: { series: SeriesData }) {
  return (
    <div
      className="h-64 w-full min-w-0"
      aria-label={`${series.label} chart, ${series.flagged.length} flagged points`}
    >
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={series.values.map((value, index) => ({ value, index }))}>
          <CartesianGrid stroke="var(--border)" />
          <XAxis dataKey="index" stroke="var(--muted-foreground)" />
          <YAxis stroke="var(--muted-foreground)" />
          <Tooltip
            contentStyle={{
              background: "var(--popover)",
              borderColor: "var(--border)",
              color: "var(--foreground)",
            }}
          />
          <Line
            type="linear"
            dataKey="value"
            stroke="var(--neon)"
            dot={false}
            isAnimationActive={false}
          />
          {series.flagged.map((index) => {
            const value = series.values[index];
            return value === undefined ? null : (
              <ReferenceDot
                key={index}
                x={index}
                y={value}
                r={4}
                fill="var(--destructive)"
                stroke="var(--destructive)"
              />
            );
          })}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
