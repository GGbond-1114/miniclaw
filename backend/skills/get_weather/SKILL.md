---
name: get_weather
description: 获取指定城市的实时天气信息
usage: "查询北京的天气"
---

# Get Weather Skill

This skill allows you to get the current weather for a specific city.

## Steps

1.  **Identify the city**: Extract the city name from the user's request.
2.  **Construct the URL**: Use `wttr.in` service. Format: `https://wttr.in/{CityName}?format=3`
    *   Example: `https://wttr.in/Beijing?format=3`
3.  **Fetch the data**: Use the `fetch_url` tool to get the weather information.
4.  **Return the result**: Present the weather information to the user.

## Example

User: "What's the weather in Shanghai?"
Agent:
1.  Calls `fetch_url("https://wttr.in/Shanghai?format=3")`
2.  Returns the output.
