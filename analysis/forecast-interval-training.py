"""Generate linear category residuals for all individual training profiles."""
import argparse
import json
from collections import defaultdict
from itertools import groupby
from pathlib import Path
from statistics import mean
from datetime import date


def residuals(games, risk=False):
    history = defaultdict(list)
    results = []
    for day, slate in groupby(sorted(games.items(), key=lambda item: (item[1]['date'], item[0])), key=lambda item: item[1]['date']):
        current = {}
        for _, game in slate:
            for pid, stats in game['skaters'].items():
                assert pid not in current
                if len(stats) != 5 or any(type(v) is not int or v < 0 for v in stats):
                    continue
                current[pid] = stats
                previous = history[pid]
                if len(previous) < 3:
                    continue
                recent = previous[-5:]
                days = [d for d, _ in recent] + [day]
                if any((date.fromisoformat(b)-date.fromisoformat(a)).days >= 14 for a,b in zip(days, days[1:])):
                    continue
                weight = .6*len(recent)/5
                prediction = [(mean(s[i] for _,s in previous)*(1-weight)+mean(s[i] for _,s in recent)*weight)*(1.1 if i>=3 else 1)
                              for i in range(5)]
                row = dict(date=day, forecast=prediction, residual=[actual-predicted for actual,predicted in zip(stats,prediction)])
                if risk:
                    sample = previous[-10:]
                    for i in range(len(sample)-1, 0, -1):
                        if (date.fromisoformat(sample[i][0])-date.fromisoformat(sample[i-1][0])).days >= 14:
                            sample = sample[i:]
                            break
                    scores = [stats for _, stats in sample]
                    averages = [mean(s[i] for s in scores) for i in range(5)]
                    # Covariance coefficients for variance of arbitrary category-weighted FPTS.
                    covariance = [sum((s[i]-averages[i])*(s[j]-averages[j]) for s in scores)/(len(scores)-1)*(2 if i!=j else 1)
                                  for i in range(5) for j in range(i,5)]
                    row.update(riskCount=len(scores), covariance=covariance)
                results.append(row)
        for pid, stats in current.items():
            history[pid].append((day,stats))
    return results


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive',type=Path)
    parser.add_argument('--risk', action='store_true', help='include up to ten prior-match covariance data')
    args=parser.parse_args()
    print(json.dumps(residuals(json.loads(args.archive.read_text())['games'], args.risk)))
