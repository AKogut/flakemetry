import json
from pathlib import Path

from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.sdk.trace.id_generator import IdGenerator
from opentelemetry.trace import Status, StatusCode

STATUS = {"ok": StatusCode.OK, "error": StatusCode.ERROR, "unset": StatusCode.UNSET}

run = json.loads((Path(__file__).parent / "run.json").read_text())


class RunIds(IdGenerator):
    def __init__(self) -> None:
        self.span_ids = [int(span["spanId"], 16) for span in run["spans"]]

    def generate_trace_id(self) -> int:
        return int(run["traceId"], 16)

    def generate_span_id(self) -> int:
        return self.span_ids.pop(0)


provider = TracerProvider(resource=Resource.create(run["resource"]), id_generator=RunIds())
provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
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
print(f"sent {len(run['spans'])} spans as OTLP/HTTP protobuf from Python")
