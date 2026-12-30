{{- define "flakemetry.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "flakemetry.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "flakemetry.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "flakemetry.labels" -}}
helm.sh/chart: {{ include "flakemetry.chart" . }}
{{ include "flakemetry.selectorLabels" . }}
app.kubernetes.io/version: {{ .Values.image.tag | toString | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "flakemetry.selectorLabels" -}}
app.kubernetes.io/name: {{ include "flakemetry.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "flakemetry.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "flakemetry.fullname" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- default "default" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{- define "flakemetry.secretName" -}}
{{- if .Values.existingSecret -}}
{{- .Values.existingSecret -}}
{{- else -}}
{{- printf "%s-secrets" (include "flakemetry.fullname" .) -}}
{{- end -}}
{{- end -}}

{{/* component image ref: (dict "root" $ "name" "flakemetry-api" "tag" "") */}}
{{- define "flakemetry.image" -}}
{{- $root := .root -}}
{{- $tag := .tag | default $root.Values.image.tag -}}
{{- printf "%s/%s/%s:%s" $root.Values.image.registry $root.Values.image.repository .name $tag -}}
{{- end -}}

{{/* component image pull policy: (dict "root" $ "tag" "") */}}
{{- define "flakemetry.imagePullPolicy" -}}
{{- $tag := .tag | default .root.Values.image.tag | toString -}}
{{- .root.Values.image.pullPolicy | default (ternary "Always" "IfNotPresent" (eq $tag "latest")) -}}
{{- end -}}

{{/* Shared env referencing the secret; used by api, worker, web. */}}
{{- define "flakemetry.commonEnv" -}}
- name: DATABASE_URL
  valueFrom:
    secretKeyRef:
      name: {{ include "flakemetry.secretName" . }}
      key: database-url
- name: FLAKEMETRY_S3_BUCKET
  value: {{ .Values.storage.bucket | quote }}
- name: FLAKEMETRY_S3_ENDPOINT
  value: {{ .Values.storage.endpoint | quote }}
- name: FLAKEMETRY_S3_PUBLIC_ENDPOINT
  value: {{ .Values.storage.publicEndpoint | quote }}
- name: FLAKEMETRY_S3_REGION
  value: {{ .Values.storage.region | quote }}
- name: FLAKEMETRY_S3_FORCE_PATH_STYLE
  value: {{ .Values.storage.forcePathStyle | quote }}
- name: FLAKEMETRY_S3_ACCESS_KEY_ID
  valueFrom:
    secretKeyRef:
      name: {{ include "flakemetry.secretName" . }}
      key: s3-access-key-id
      optional: true
- name: FLAKEMETRY_S3_SECRET_ACCESS_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "flakemetry.secretName" . }}
      key: s3-secret-access-key
      optional: true
{{- end -}}

{{- define "flakemetry.selfTelemetryEnv" -}}
- name: FLAKEMETRY_SELF_OTEL_ENDPOINT
  value: {{ .Values.selfTelemetry.otlpEndpoint | quote }}
- name: OTEL_METRIC_EXPORT_INTERVAL
  value: {{ .Values.selfTelemetry.exportIntervalMs | quote }}
{{- end -}}

{{- define "flakemetry.databaseCaEnv" -}}
- name: NODE_EXTRA_CA_CERTS
  value: /etc/flakemetry/database-ca/ca.pem
{{- end -}}

{{/* the folders a component writes to. Next.js keeps two caches next to its build. */}}
{{- define "flakemetry.writablePaths" -}}
tmp: /tmp
{{- if eq .component "web" }}
next-cache: /app/apps/web/.next/cache
route-cache: /app/apps/web/.next/server/route-cache
{{- end }}
{{- end -}}

{{/* (dict "root" $ "component" "api"), and the same for the volumes below */}}
{{- define "flakemetry.volumeMounts" -}}
volumeMounts:
  {{- range $name, $path := include "flakemetry.writablePaths" . | fromYaml }}
  - name: {{ $name }}
    mountPath: {{ $path }}
  {{- end }}
  {{- if .root.Values.database.caBundle }}
  - name: database-ca
    mountPath: /etc/flakemetry/database-ca
    readOnly: true
  {{- end }}
{{- end -}}

{{- define "flakemetry.volumes" -}}
volumes:
  {{- range $name, $path := include "flakemetry.writablePaths" . | fromYaml }}
  - name: {{ $name }}
    emptyDir: {}
  {{- end }}
  {{- if .root.Values.database.caBundle }}
  - name: database-ca
    configMap:
      name: {{ include "flakemetry.fullname" .root }}-{{ ternary "migrate-database-ca" "database-ca" (eq .component "migrate") }}
  {{- end }}
{{- end -}}

{{- define "flakemetry.secretData" -}}
database-url: {{ required "database.url is required (or set existingSecret)" .Values.database.url | quote }}
s3-access-key-id: {{ .Values.storage.accessKeyId | quote }}
s3-secret-access-key: {{ .Values.storage.secretAccessKey | quote }}
auth-secret: {{ required "auth.secret is required (or set existingSecret)" .Values.auth.secret | quote }}
auth-github-id: {{ .Values.auth.githubId | quote }}
auth-github-secret: {{ .Values.auth.githubSecret | quote }}
ai-api-key: {{ .Values.ai.apiKey | quote }}
{{- end -}}

{{- define "flakemetry.databaseCaData" -}}
ca.pem: |
  {{- .Values.database.caBundle | trim | nindent 2 }}
{{- end -}}

{{- define "flakemetry.podAnnotations" -}}
{{- $annotations := deepCopy .Values.podAnnotations -}}
{{- if not .Values.existingSecret -}}
{{- $_ := set $annotations "checksum/secret" (include "flakemetry.secretData" . | sha256sum) -}}
{{- end -}}
{{- if .Values.database.caBundle -}}
{{- $_ := set $annotations "checksum/database-ca" (include "flakemetry.databaseCaData" . | sha256sum) -}}
{{- end -}}
{{- if $annotations -}}
{{- toYaml $annotations -}}
{{- end -}}
{{- end -}}

{{- define "flakemetry.componentLabels" -}}
{{ include "flakemetry.selectorLabels" .root }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{/* where a component's pods run: (dict "root" $ "component" "api" "values" .Values.api) */}}
{{- define "flakemetry.scheduling" -}}
{{- $scheduling := dict -}}
{{- range $field := list "nodeSelector" "tolerations" "affinity" -}}
{{- with index $.values $field -}}
{{- $_ := set $scheduling $field . -}}
{{- end -}}
{{- end -}}
{{- $own := dict "matchLabels" (include "flakemetry.componentLabels" . | fromYaml) -}}
{{- $constraints := list -}}
{{- range .values.topologySpreadConstraints -}}
{{- $constraints = append $constraints (hasKey . "labelSelector" | ternary . (set (deepCopy .) "labelSelector" $own)) -}}
{{- end -}}
{{- with $constraints -}}
{{- $_ := set $scheduling "topologySpreadConstraints" . -}}
{{- end -}}
{{- with $scheduling -}}
{{- toYaml . -}}
{{- end -}}
{{- end -}}

{{/* fewest replicas a component runs: its values, such as .Values.api */}}
{{- define "flakemetry.guaranteedReplicas" -}}
{{- .autoscaling.enabled | ternary .autoscaling.minReplicas .replicaCount -}}
{{- end -}}

{{- define "flakemetry.dashboardUrl" -}}
{{- (.Values.publicUrls).dashboard | default .Values.auth.url -}}
{{- end -}}

{{- define "flakemetry.apiUrl" -}}
{{- if (.Values.publicUrls).api -}}
{{- .Values.publicUrls.api -}}
{{- else if .Values.ingress.enabled -}}
{{- printf "%s://%s" ((urlParse .Values.auth.url).scheme | default "https") .Values.ingress.api.host -}}
{{- end -}}
{{- end -}}

{{- define "flakemetry.publicUrlEnv" -}}
{{- $given := list -}}
{{- range .extraEnv -}}
{{- $given = append $given .name -}}
{{- end -}}
{{- $env := list -}}
{{- range $name, $url := .urls -}}
{{- if and $url (not (has $name $given)) -}}
{{- $env = append $env (dict "name" $name "value" $url) -}}
{{- end -}}
{{- end -}}
{{- if $env -}}
{{- toYaml $env -}}
{{- end -}}
{{- end -}}
