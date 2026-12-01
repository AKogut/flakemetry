import json
import os
import sys
from pathlib import Path

from opentelemetry import trace
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor, SpanExportResult
from opentelemetry.sdk.trace.id_generator import IdGenerator
from opentelemetry.trace import Status, StatusCode

STATUS = {"ok": StatusCode.OK, "error": StatusCode.ERROR, "unset": StatusCode.UNSET}

PROTOCOL = os.environ.get("OTEL_EXPORTER_OTLP_TRACES_PROTOCOL", "http/protobuf")
if PROTOCOL == "grpc":
    from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import OTLPSpanExporter

    TRANSPORT = "OTLP/gRPC"
elif PROTOCOL == "http/protobuf":
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter

    TRANSPORT = "OTLP/HTTP protobuf"
else:
    print(f"this sender does not take OTEL_EXPORTER_OTLP_TRACES_PROTOCOL={PROTOCOL}", file=sys.stderr)
    sys.exit(2)

arguments = [argument for argument in sys.argv[1:] if not argument.startswith("--")]
expect_split = "--expect-split" in sys.argv[1:]
source = Path(arguments[0]) if arguments else Path(__file__).parent / "run.json"
run = json.loads(source.read_text())


class RunIds(IdGenerator):
    def __init__(self) -> None:
        self.span_ids = [int(span["spanId"], 16) for span in run["spans"]]

    def generate_trace_id(self) -> int:
        return int(run["traceId"], 16)

    def generate_span_id(self) -> int:
        return self.span_ids.pop(0)


class CountingExporter(OTLPSpanExporter):
    exports = 0
    failures = 0

    def export(self, spans):
        CountingExporter.exports += 1
        result = super().export(spans)
        if result != SpanExportResult.SUCCESS:
            CountingExporter.failures += 1
        return result


provider = TracerProvider(resource=Resource.create(run["resource"]), id_generator=RunIds())
provider.add_span_processor(BatchSpanProcessor(CountingExporter()))
tracer = provider.get_tracer("flakemetry-otel-smoke")

opened = {}
for definition in run["spans"]:
    parent = opened.get(definition.get("parent"))
    span = tracer.start_span(
        definition["name"],
        context=trace.set_span_in_context(parent) if parent else None,
        attributes=definition["attributes"],
        start_time=int(definition["start"]),
    )
    for event in definition.get("events", []):
        span.add_event(event["name"], event["attributes"], timestamp=int(event["time"]))
    span.set_status(Status(STATUS[definition["status"]]))
    opened[definition["spanId"]] = span

for definition in reversed(run["spans"]):
    opened[definition["spanId"]].end(end_time=int(definition["end"]))

provider.force_flush()
provider.shutdown()
print(
    f"sent {len(run['spans'])} spans in {CountingExporter.exports} export(s) "
    f"as {TRANSPORT} from Python, with the default batch processor"
)
if CountingExporter.failures > 0:
    print(f"{CountingExporter.failures} export(s) failed", file=sys.stderr)
    sys.exit(1)
if expect_split and CountingExporter.exports < 2:
    print("the run went out in one export, so it says nothing about assembly", file=sys.stderr)
    sys.exit(1)
