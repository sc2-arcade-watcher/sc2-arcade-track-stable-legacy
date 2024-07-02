# syntax=docker/dockerfile:1.7-labs

FROM darthsim/imgproxy:v3.24

ADD ./presets.conf /

CMD [ "imgproxy", "-presets", "/presets.conf" ]
