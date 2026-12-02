"""Validate a canonical telemetry CSV and write derived clean/quarantine outputs."""

import argparse
import json

from dataset_pipeline import load_csv


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input_csv")
    parser.add_argument("clean_csv")
    parser.add_argument("--quarantine-csv", required=True)
    parser.add_argument("--report-json", required=True)
    args = parser.parse_args()
    prepared = load_csv(args.input_csv)
    prepared.records.to_csv(args.clean_csv, index=False)
    prepared.quarantined.to_csv(args.quarantine_csv, index=False)
    report = {**prepared.quality_report, "dataset_fingerprint": prepared.fingerprint}
    with open(args.report_json, "w", encoding="utf-8") as handle:
        json.dump(report, handle, indent=2, default=str)
    print(json.dumps(report, indent=2, default=str))


if __name__ == "__main__":
    main()
